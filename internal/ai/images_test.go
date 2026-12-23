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
	_, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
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
	addAsset(t, store, "photo", "private.png", artwork.Bytes())
	doc, err := store.Read("photo")
	if err != nil {
		t.Fatal(err)
	}
	q := ImageRequest{Prompt: "Make it blue", Source: &ImageSource{ID: "photo", Hash: doc.Hash}}
	if data := call(t, mux, "POST", "/api/ai/images", q, 200); !bytes.Equal(data, edited.Bytes()) {
		t.Fatal("expected edited image")
	}
	for _, reason := range []string{"unchanged", "can edit images"} {
		response := string(call(t, mux, "POST", "/api/ai/images", q, 502))
		if !strings.Contains(response, reason) || strings.Contains(response, "sensitive error") {
			t.Fatalf("expected safe guidance for %s, got %s", reason, response)
		}
	}
	q.Source.Hash = "stale"
	call(t, mux, "POST", "/api/ai/images", q, 409)
	q.Source.ID = "main"
	call(t, mux, "POST", "/api/ai/images", q, 400)
	addAsset(t, store, "bad", "bad.png", []byte("not an image"))
	bad, err := store.Read("bad")
	if err != nil {
		t.Fatal(err)
	}
	q.Source = &ImageSource{ID: "bad", Hash: bad.Hash}
	call(t, mux, "POST", "/api/ai/images", q, 400)
	after, err := store.Read("photo")
	if calls != 4 || err != nil || after.Hash != doc.Hash || after.Revision != doc.Revision {
		t.Fatal("invalid edit forwarded or source changed")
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
	_, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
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
	addAsset(t, store, "photo", "private.png", artwork.Bytes())
	doc, err := store.Read("photo")
	if err != nil {
		t.Fatal(err)
	}
	q := ImageRequest{Prompt: "Make it blue", Source: &ImageSource{ID: "photo", Hash: doc.Hash}}
	if data := call(t, mux, "POST", "/api/ai/images", q, 200); !bytes.Equal(data, edited.Bytes()) {
		t.Fatal("expected edited image")
	}
	if !slices.Equal(paths, []string{"/v1/images/edits", "/v1/images"}) {
		t.Fatalf("unexpected requests %v", paths)
	}
	// Report why the request that reached the image model failed.
	status = 402
	response := string(call(t, mux, "POST", "/api/ai/images", q, 502))
	if !strings.Contains(response, "HTTP 402") || strings.Contains(response, "sensitive error") {
		t.Fatalf("expected the second status, got %s", response)
	}
}

func TestImageCommentOnlyProposesEdits(t *testing.T) {
	var imageBytes bytes.Buffer
	if err := png.Encode(&imageBytes, image.NewGray(image.Rect(0, 0, 8, 6))); err != nil {
		t.Fatal(err)
	}
	calls := 0
	s, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		body, err := io.ReadAll(r.Body)
		var q struct {
			Model    string        `json:"model"`
			Messages []message     `json:"messages"`
			Tools    []offeredTool `json:"tools"`
		}
		if err != nil || r.URL.Path != "/v1/chat/completions" || json.Unmarshal(body, &q) != nil ||
			q.Model != "synthetic-model" || len(q.Tools) != 3 || q.Tools[1].Function.Name != "resize_preview" || q.Tools[0].Function.Name != "edit_image" || q.Tools[2].Function.Name != "draw_on_image" ||
			len(q.Messages) != 3 || q.Messages[1].Role != "assistant" || q.Messages[1].Content != "Last reply" ||
			!bytes.Contains(body, []byte(dataURL("image/png", imageBytes.Bytes()))) || bytes.Contains(body, []byte("private.png")) {
			t.Error("unexpected vision request")
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case bytes.Contains(body, []byte("Resize display")):
			io.WriteString(w, `{"choices":[{"message":{"tool_calls":[{"id":"one","function":{"name":"resize_preview","arguments":"{\"height\":450}"}}]},"finish_reason":"tool_calls"}]}`)
		case bytes.Contains(body, []byte("Which color?")):
			io.WriteString(w, `{"choices":[{"message":{"content":"Black."},"finish_reason":"stop"}]}`)
		case bytes.Contains(body, []byte("Bad proposal")):
			io.WriteString(w, `{"choices":[{"message":{"tool_calls":[{"id":"one","function":{"name":"edit_image","arguments":"{\"prompt\":\"Paint\",\"source\":\"other\"}"}}]},"finish_reason":"tool_calls"}]}`)
		default:
			io.WriteString(w, `{"choices":[{"message":{"tool_calls":[{"id":"one","function":{"name":"edit_image","arguments":"{\"prompt\":\"Change the black square to blue.\"}"}}]},"finish_reason":"tool_calls"}]}`)
		}
	})
	addAsset(t, store, "photo", "private.png", imageBytes.Bytes())
	doc, err := store.Read("photo")
	if err != nil {
		t.Fatal(err)
	}
	const path = "/api/ai/image-comment"
	q := map[string]any{"prompt": "Which color?", "source": ImageSource{ID: "photo", Hash: doc.Hash}, "history": []map[string]string{{"author": "ai", "text": "Last reply"}}}
	if got := string(call(t, mux, "POST", path, q, 200)); got != `{"reply":"Black."}` {
		t.Error(got)
	}
	q["prompt"] = "Make it blue"
	if got := string(call(t, mux, "POST", path, q, 200)); got != `{"edit":"Change the black square to blue."}` {
		t.Error(got)
	}
	q["prompt"] = "Bad proposal"
	call(t, mux, "POST", path, q, 502)
	s.config.ImageModel = ""
	q["prompt"] = "Resize display"
	if got := string(call(t, mux, "POST", path, q, 200)); !strings.Contains(got, `"layout":{"height":450}`) {
		t.Error(got)
	}
	q["prompt"] = "Make it blue"
	call(t, mux, "POST", path, q, 400)
	q["source"] = ImageSource{ID: "photo", Hash: "stale"}
	call(t, mux, "POST", path, q, 409)
	delete(q, "source")
	call(t, mux, "POST", path, q, 400)
	s.config.Configured = false
	call(t, mux, "POST", path, q, 503)
	after, err := store.Read("photo")
	if calls != 5 || err != nil || doc.Revision != after.Revision || doc.Hash != after.Hash {
		t.Fatal("invalid input forwarded or original modified")
	}
}

func TestImageCommentDrawsMarks(t *testing.T) {
	var imageBytes bytes.Buffer
	if err := png.Encode(&imageBytes, image.NewGray(image.Rect(0, 0, 8, 6))); err != nil {
		t.Fatal(err)
	}
	var arguments, sent string
	calls := 0
	s, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		body, _ := io.ReadAll(r.Body)
		sent = string(body)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"message":{"tool_calls":[{"id":"one","function":{"name":"draw_on_image","arguments":%q}}]},"finish_reason":"tool_calls"}]}`, arguments)
	})
	addAsset(t, store, "photo", "private.png", imageBytes.Bytes())
	doc, err := store.Read("photo")
	if err != nil {
		t.Fatal(err)
	}
	// Drawing needs no image model.
	s.config.ImageModel = ""
	const path = "/api/ai/image-comment"
	q := map[string]any{
		"prompt": "Point at the corner",
		"source": ImageSource{ID: "photo", Hash: doc.Hash},
		"marks":  []PlacedMark{{ID: 1, Kind: "text", Color: "red", To: Point{120, 40}, Text: "Old label"}},
	}
	for _, tc := range []struct{ arguments, want string }{
		{
			`{"marks":[{"kind":"arrow","color":"blue","size":"thick","points":[{"x":500,"y":500},{"x":-4,"y":1002.5}]}],"remove":[1]}`,
			`{"draw":{"marks":[{"kind":"arrow","color":"blue","size":"thick","points":[{"x":500,"y":500},{"x":0,"y":1000}]}],"remove":[1]}}`,
		},
		{`{"marks":[],"remove":[1]}`, `{"draw":{"marks":[],"remove":[1]}}`},
		{
			`{"marks":[{"kind":"arrow","text":"Here","points":[{"x":1,"y":1},{"x":90,"y":1}]}]}`,
			`{"draw":{"marks":[{"kind":"arrow","points":[{"x":1,"y":1},{"x":90,"y":1}],"text":"Here"}]}}`,
		},
	} {
		arguments = tc.arguments
		if got := string(call(t, mux, "POST", path, q, 200)); got != tc.want {
			t.Errorf("got %s", got)
		}
	}
	if !strings.Contains(sent, "8 × 6 pixels") || !strings.Contains(sent, "15 units of x per character and 48 units of y") || !strings.Contains(sent, "Old label") || strings.Contains(sent, "private.png") {
		t.Error("unexpected picture details")
	}
	for _, invalid := range []string{
		`{"marks":[]}`,
		`{"marks":[],"remove":[2]}`,
		`{"marks":[],"remove":[1,1]}`,
		`{"marks":[{"kind":"image","points":[{"x":1,"y":1},{"x":2,"y":2}]}]}`,
		`{"marks":[{"kind":"line","points":[{"x":1,"y":1}]}]}`,
		`{"marks":[{"kind":"rect","points":[{"x":1,"y":1},{"x":1,"y":1}]}]}`,
		`{"marks":[{"kind":"pen","color":"url(#x)","points":[{"x":1,"y":1},{"x":2,"y":2}]}]}`,
		`{"marks":[{"kind":"text","text":" ","points":[{"x":1,"y":1}]}]}`,
		`{"marks":[{"kind":"line","text":"no","points":[{"x":1,"y":1},{"x":2,"y":2}]}]}`,
		`{"marks":[{"kind":"line","src":"x","points":[{"x":1,"y":1},{"x":2,"y":2}]}]}`,
	} {
		arguments = invalid
		call(t, mux, "POST", path, q, 502)
	}
	before := calls
	q["marks"] = []PlacedMark{{ID: 7, Kind: "line"}}
	call(t, mux, "POST", path, q, 400)
	if calls != before {
		t.Error("invalid marks reached the provider")
	}
}

func TestDrawingToolOffersEveryMark(t *testing.T) {
	var schema struct {
		Properties struct {
			Marks struct {
				Items struct {
					Properties struct {
						Kind  struct{ Enum []MarkKind }
						Color struct{ Enum []MarkColor }
						Size  struct{ Enum []MarkSize }
					}
				}
			}
		}
	}
	if err := json.Unmarshal(drawOnImage.Parameters, &schema, json.MatchCaseInsensitiveNames(true)); err != nil {
		t.Fatal(err)
	}
	mark := schema.Properties.Marks.Items.Properties
	if !slices.Equal(mark.Kind.Enum, markKinds) || !slices.Equal(mark.Color.Enum, markColors) || !slices.Equal(mark.Size.Enum, markSizes) {
		t.Errorf("the model is offered %v, %v, %v", mark.Kind.Enum, mark.Color.Enum, mark.Size.Enum)
	}
}
