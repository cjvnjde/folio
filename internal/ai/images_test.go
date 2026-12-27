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
	"slices"
	"strings"
	"testing"
	"time"
)

func TestImageGeneration(t *testing.T) {
	var artwork, photo bytes.Buffer
	img := image.NewGray(image.Rect(0, 0, 8, 6))
	if err := png.Encode(&artwork, img); err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(&photo, img, nil); err != nil {
		t.Fatal(err)
	}
	longPrompt := strings.Repeat("é", 4097)
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var q ImageRequest
		if r.Method != "POST" || r.URL.Path != "/v1/images/generations" || r.Header.Get("Authorization") != "Bearer synthetic" || r.Header.Get("Content-Type") != "application/json" || json.UnmarshalRead(r.Body, &q, json.RejectUnknownMembers(true)) != nil || q.Prompt != "A lighthouse" && q.Prompt != longPrompt {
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
	data, err := json.Marshal(s.Config())
	if err != nil || !bytes.Contains(data, []byte(`"imageModel":"illustrator"`)) || !bytes.Contains(data, []byte(`"imageModels":["camera","illustrator"]`)) {
		t.Fatalf("missing image model choices: %s %v", data, err)
	}
	for _, tc := range []struct {
		body, mediaType string
		want            []byte
	}{
		{`{"prompt":"A lighthouse"}`, "image/png", artwork.Bytes()},
		{`{"prompt":"` + longPrompt + `"}`, "image/png", artwork.Bytes()},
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
		{"prompt": " "}, {"prompt": "a\x00b"},
		{"prompt": "paint", "model": "synthetic-model"}, {"prompt": "paint", "url": "https://example.invalid"},
	} {
		call(t, mux, "POST", "/api/ai/images", body, 400)
	}
	call(t, mux, "POST", "/api/ai/images", ImageRequest{Prompt: strings.Repeat("a", maxRequestBytes)}, 413)
	s.config.Configured = false
	call(t, mux, "POST", "/api/ai/images", ImageRequest{Prompt: "paint"}, 503)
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
		var q ImageRequest
		if r.URL.Path != "/v1/images/generations" || json.UnmarshalRead(r.Body, &q) != nil {
			t.Error("followed a provider-supplied URL")
			return
		}
		switch q.Prompt {
		case "status":
			http.Error(w, "secret", http.StatusForbidden)
		case "redirect":
			http.Redirect(w, r, "/secret", http.StatusTemporaryRedirect)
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
		data := call(t, mux, "POST", "/api/ai/images", ImageRequest{Prompt: prompt}, 502)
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
	call(t, mux, "POST", "/api/ai/images", ImageRequest{Prompt: "paint"}, 503)
}

func TestImageEditUsesVerifiedAsset(t *testing.T) {
	var artwork, edited bytes.Buffer
	img := image.NewGray(image.Rect(0, 0, 7, 6))
	if err := png.Encode(&artwork, img); err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(&edited, img, nil); err != nil {
		t.Fatal(err)
	}
	calls := 0
	service, _, _ := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == 4 && r.URL.Path == "/v1/images" {
			w.WriteHeader(404)
			return
		}
		if r.URL.Path != "/v1/images/edits" || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer synthetic" || r.ParseMultipartForm(1<<20) != nil {
			t.Error("expected authenticated image edit")
			w.WriteHeader(400)
			return
		}
		f, h, err := r.FormFile("image")
		if err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		defer f.Close()
		data, err := io.ReadAll(f)
		if err != nil || !bytes.Equal(data, artwork.Bytes()) || h.Filename != "source.png" || h.Header.Get("Content-Type") != "image/png" || r.FormValue("prompt") != "Make it blue" || r.FormValue("model") != "illustrator" || len(r.MultipartForm.Value) != 2 || len(r.MultipartForm.File) != 1 {
			t.Error("unexpected provider inputs")
		}
		if calls == 2 {
			fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, base64.StdEncoding.EncodeToString(data))
			return
		}
		if calls == 3 {
			http.Error(w, "sensitive error", 404)
			return
		}
		fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, base64.StdEncoding.EncodeToString(edited.Bytes()))
	})
	source, _ := parsePicture(artwork.Bytes())
	made, err := service.provider.generateImage(t.Context(), "illustrator", "Make it blue", &source)
	if err != nil || !bytes.Equal(made.data, edited.Bytes()) {
		t.Fatal("expected edited image", err)
	}
	for _, reason := range []string{"unchanged", "can edit images"} {
		_, err := service.provider.generateImage(t.Context(), "illustrator", "Make it blue", &source)
		if err == nil || !strings.Contains(err.Error(), reason) || strings.Contains(err.Error(), "sensitive error") {
			t.Fatalf("expected safe guidance for %s, got %v", reason, err)
		}
	}
}

func TestImageEditFallsBackToReferences(t *testing.T) {
	var artwork, edited bytes.Buffer
	img := image.NewGray(image.Rect(0, 0, 7, 6))
	if png.Encode(&artwork, img) != nil || jpeg.Encode(&edited, img, nil) != nil {
		t.Fatal("could not encode images")
	}
	var paths []string
	status := 200
	service, _, _ := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		if r.URL.Path != "/v1/images" {
			w.WriteHeader(404)
			return
		}
		var q struct {
			Model      string `json:"model"`
			Prompt     string `json:"prompt"`
			References []struct {
				Type string `json:"type"`
				URL  struct {
					URL string `json:"url"`
				} `json:"image_url"`
			} `json:"input_references"`
		}
		if json.UnmarshalRead(r.Body, &q, json.RejectUnknownMembers(true)) != nil || r.Header.Get("Content-Type") != "application/json" ||
			q.Model != "illustrator" || q.Prompt != "Make it blue" || len(q.References) != 1 || q.References[0].Type != "image_url" ||
			q.References[0].URL.URL != dataURL("image/png", artwork.Bytes()) {
			t.Error("unexpected provider inputs")
		}
		if status != 200 {
			http.Error(w, "sensitive error", status)
			return
		}
		fmt.Fprintf(w, `{"data":[{"b64_json":%q,"media_type":"image/jpeg"}]}`, base64.StdEncoding.EncodeToString(edited.Bytes()))
	})
	source, _ := parsePicture(artwork.Bytes())
	made, err := service.provider.generateImage(t.Context(), "illustrator", "Make it blue", &source)
	if err != nil || !bytes.Equal(made.data, edited.Bytes()) {
		t.Fatal("expected edited image", err)
	}
	if !slices.Equal(paths, []string{"/v1/images/edits", "/v1/images"}) {
		t.Fatalf("unexpected requests %v", paths)
	}
	// Report why the request that reached the image model failed.
	status = 402
	_, err = service.provider.generateImage(t.Context(), "illustrator", "Make it blue", &source)
	if err == nil || !strings.Contains(err.Error(), "HTTP 402") || strings.Contains(err.Error(), "sensitive error") {
		t.Fatalf("expected the second status, got %v", err)
	}
}

func TestDrawingToolOffersEveryMark(t *testing.T) {
	var schema struct {
		Properties struct {
			Marks struct {
				Items struct {
					Properties struct {
						Kind  struct{ Enum []MarkKind }
						Color struct{ Description string }
						Size  struct{ Enum []MarkSize }
					}
				}
			}
		}
	}
	data, err := json.Marshal(drawOnImage.Schema(nil))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &schema, json.MatchCaseInsensitiveNames(true)); err != nil {
		t.Fatal(err)
	}
	mark := schema.Properties.Marks.Items.Properties
	if !slices.Equal(mark.Kind.Enum, markKinds) || !slices.Equal(mark.Size.Enum, markSizes) {
		t.Errorf("the model is offered %v, %v", mark.Kind.Enum, mark.Size.Enum)
	}
	for _, color := range markColors {
		if !strings.Contains(mark.Color.Description, string(color)) {
			t.Errorf("the model is not told about %s", color)
		}
	}
}
