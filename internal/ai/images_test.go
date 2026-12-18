package ai

import (
	"bytes"
	"encoding/base64"
	"encoding/json/v2"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestImageModels(t *testing.T) {
	t.Setenv("AI_IMAGE_MODEL", "")
	for _, raw := range []string{`null`, `{}`, `model`, `["one","one"]`, `[""]`, `[" space"]`, `[null]`} {
		t.Setenv("AI_IMAGE_MODELS", raw)
		var c config
		if err := c.configureImages(); err == nil || !strings.Contains(err.Error(), "AI_IMAGE_MODELS") {
			t.Errorf("accepted invalid AI_IMAGE_MODELS %s: %v", raw, err)
		}
	}
	t.Setenv("AI_IMAGE_MODELS", `["fast","fine"]`)
	c := config{Configured: true}
	if err := c.configureImages(); err != nil || c.ImageModel != "fast" || strings.Join(c.ImageModels, ",") != "fast,fine" {
		t.Fatalf("missing allowlist default: %+v %v", c, err)
	}
	t.Setenv("AI_IMAGE_MODELS", `[]`)
	c = config{Configured: true}
	if err := c.configureImages(); err != nil || c.ImageModel != "" || len(c.ImageModels) != 0 {
		t.Fatalf("could not disable image generation: %+v %v", c, err)
	}
}

func TestImageGeneration(t *testing.T) {
	var artwork, photo bytes.Buffer
	img := image.NewGray(image.Rect(0, 0, 8, 6))
	if err := png.Encode(&artwork, img); err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(&photo, img, nil); err != nil {
		t.Fatal(err)
	}
	_, store, _ := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var q imageRequest
		if r.Method != "POST" || r.URL.Path != "/v1/images/generations" || r.Header.Get("Authorization") != "Bearer synthetic" || r.Header.Get("Content-Type") != "application/json" || json.UnmarshalRead(r.Body, &q, json.RejectUnknownMembers(true)) != nil || q.Prompt != "A lighthouse" {
			t.Error("unexpected image provider request")
			w.WriteHeader(400)
			return
		}
		data := artwork.Bytes()
		if q.Model == "camera" {
			data = photo.Bytes()
		} else if q.Model != "illustrator" {
			t.Errorf("unexpected image model: %s", q.Model)
		}
		fmt.Fprintf(w, `{"created":123,"data":[{"b64_json":%q,"revised_prompt":"private"}]}`, base64.StdEncoding.EncodeToString(data))
	})
	t.Setenv("AI_IMAGE_MODEL", "illustrator")
	t.Setenv("AI_IMAGE_MODELS", `["camera"]`)
	s, err := New("", store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	data, err := json.Marshal(s.Config())
	if err != nil || !bytes.Contains(data, []byte(`"imageModel":"illustrator"`)) || !bytes.Contains(data, []byte(`"imageModels":["camera","illustrator"]`)) {
		t.Fatalf("missing image model choices: %s %v", data, err)
	}
	mux := http.NewServeMux()
	s.Register(mux)
	for _, tc := range []struct {
		body, mediaType string
		want            []byte
	}{
		{`{"prompt":"A lighthouse"}`, "image/png", artwork.Bytes()},
		{`{"model":"camera","prompt":"A lighthouse"}`, "image/jpeg", photo.Bytes()},
	} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/ai/images", strings.NewReader(tc.body)))
		if w.Code != 200 || w.Header().Get("Content-Type") != tc.mediaType || w.Header().Get("Cache-Control") != "no-store" || !bytes.Equal(w.Body.Bytes(), tc.want) {
			t.Errorf("expected %s image, got HTTP %d %s", tc.mediaType, w.Code, w.Header().Get("Content-Type"))
		}
	}
}

func TestImageRequestRejected(t *testing.T) {
	s, _, mux := providerFixture(t, func(http.ResponseWriter, *http.Request) {
		t.Error("invalid request reached provider")
	})
	for _, body := range []map[string]string{
		{"prompt": " "}, {"prompt": "a\x00b"}, {"prompt": strings.Repeat("é", 4097)},
		{"prompt": "paint", "model": "synthetic-model"}, {"prompt": "paint", "url": "https://example.invalid"},
	} {
		call(t, mux, "POST", "/api/ai/images", body, 400)
	}
	call(t, mux, "POST", "/api/ai/images", imageRequest{Prompt: strings.Repeat("a", 64<<10)}, 413)
	s.config.Configured = false
	call(t, mux, "POST", "/api/ai/images", imageRequest{Prompt: "paint"}, 503)
}

func TestImageProviderFailure(t *testing.T) {
	var oversized, valid bytes.Buffer
	if err := png.Encode(&oversized, image.NewGray(image.Rect(0, 0, 4097, 1))); err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(&valid, image.NewGray(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	_, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var q imageRequest
		if r.URL.Path != "/v1/images/generations" || json.UnmarshalRead(r.Body, &q) != nil {
			t.Error("followed a provider-supplied URL")
			return
		}
		switch q.Prompt {
		case "status":
			http.Error(w, "secret", 403)
		case "redirect":
			http.Redirect(w, r, "/secret", 307)
		case "url":
			fmt.Fprintf(w, `{"data":[{"url":"http://%s/secret"}]}`, r.Host)
		case "invalid":
			io.WriteString(w, `{"data":[{"b64_json":"!secret"}]}`)
		case "oversized", "truncated":
			data := oversized.Bytes()
			if q.Prompt == "truncated" {
				data = valid.Bytes()[:valid.Len()-12] // intact header, missing IEND
			}
			fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, base64.StdEncoding.EncodeToString(data))
		}
	})
	for _, prompt := range []string{"status", "redirect", "url", "invalid", "oversized", "truncated"} {
		data := call(t, mux, "POST", "/api/ai/images", imageRequest{Prompt: prompt}, 502)
		var result struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(data, &result) != nil || result.Error == "" || strings.Contains(result.Error, "secret") || prompt == "status" && !strings.Contains(result.Error, "403") {
			t.Errorf("unsafe or missing %s error: %s", prompt, data)
		}
	}
}

func TestImageShutdown(t *testing.T) {
	entered, canceled := make(chan struct{}), make(chan struct{})
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		close(entered)
		select {
		case <-r.Context().Done():
			close(canceled)
		case <-time.After(3 * time.Second):
			t.Error("image generation was not canceled")
		}
	})
	done := make(chan struct{})
	go func() {
		defer close(done)
		mux.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/ai/images", strings.NewReader(`{"prompt":"paint"}`)))
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("provider not contacted")
	}
	s.Close()
	<-done
	select {
	case <-canceled:
	case <-time.After(2 * time.Second):
		t.Fatal("provider was not disconnected")
	}
	call(t, mux, "POST", "/api/ai/images", imageRequest{Prompt: "paint"}, 503)
}
