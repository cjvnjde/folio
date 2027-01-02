package ai

import (
	"bytes"
	"encoding/json/v2"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

// speak sends a recording the way the browser does.
func speak(t *testing.T, mux http.Handler, field, name string, data []byte) (int, string) {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreateFormFile(field, name)
	if err != nil {
		t.Fatal(err)
	}
	part.Write(data)
	form.Close()
	r := httptest.NewRequest("POST", "/api/ai/transcripts", &body)
	r.Header.Set("Content-Type", form.FormDataContentType())
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	return w.Code, w.Body.String()
}

// voiceFixture is a provider with one voice model, which the owner chose.
func voiceFixture(t *testing.T, transcribe http.HandlerFunc) (*Service, http.Handler) {
	t.Helper()
	s, _, mux := modelFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"listener"}]}`)
			return
		}
		transcribe(w, r)
	})
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Models: map[string][]string{}, ImageModels: []string{}, VoiceModel: "listener",
	}, 200)
	return s, mux
}

func TestTranscript(t *testing.T) {
	_, mux := voiceFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/v1/audio/transcriptions" || r.Header.Get("Authorization") != "Bearer synthetic" {
			t.Error("wrong request", r.Method, r.URL.Path)
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
			return
		}
		// Neither the name of the file nor anything else about the note leaves.
		if want := map[string][]string{"model": {"listener"}, "response_format": {"json"}}; !reflect.DeepEqual(r.MultipartForm.Value, want) {
			t.Errorf("wrong fields: %v", r.MultipartForm.Value)
		}
		file, header, err := r.FormFile("file")
		if err != nil {
			t.Error(err)
			return
		}
		data, _ := io.ReadAll(file)
		if string(data) != "sound" || header.Filename != "audio.m4a" || header.Header.Get("Content-Type") != "audio/mp4" {
			t.Errorf("wrong file: %q %v", data, header)
		}
		io.WriteString(w, `{"text":" Guten Tag.\u0000 And hello. \n","usage":{"cost":0.1}}`)
	})
	if code, body := speak(t, mux, "file", "Doctor's visit.M4A", []byte("sound")); code != 200 || body != `{"text":"Guten Tag. And hello."}` {
		t.Fatal(code, body)
	}
}

func TestSilentRecording(t *testing.T) {
	_, mux := voiceFixture(t, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"text":""}`) })
	if code, body := speak(t, mux, "file", "a.ogg", []byte("sound")); code != 200 || body != `{"text":""}` {
		t.Fatal(code, body)
	}
}

func TestRefusedRecordings(t *testing.T) {
	_, mux := voiceFixture(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("an unusable recording reached the provider")
	})
	for _, tc := range []struct {
		field, name string
		data        []byte
		code        int
	}{
		{"file", "a.m4a", nil, 400},
		{"audio", "a.m4a", []byte("sound"), 400},
		{"file", "a.exe", []byte("sound"), 400},
		{"file", "m4a", []byte("sound"), 400},
		{"file", "a.wav", make([]byte, maxSoundBytes+1), 413},
		{"file", "a.wav", make([]byte, maxSoundBytes+1<<20), 413},
	} {
		if code, body := speak(t, mux, tc.field, tc.name, tc.data); code != tc.code {
			t.Errorf("%s %s of %d bytes: %d %s", tc.field, tc.name, len(tc.data), code, body)
		}
	}
	r := httptest.NewRequest("POST", "/api/ai/transcripts", strings.NewReader("--cut\r\n"))
	r.Header.Set("Content-Type", "multipart/form-data; boundary=cut")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != 400 {
		t.Error("took a form that ends in the middle", w.Code)
	}
}

func TestFailedTranscripts(t *testing.T) {
	var answer http.HandlerFunc
	s, mux := voiceFixture(t, func(w http.ResponseWriter, r *http.Request) { answer(w, r) })
	say := func(code int, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(code)
			io.WriteString(w, body)
		}
	}
	for _, tc := range []struct {
		answer http.HandlerFunc
		want   string
	}{
		{say(400, `{"error":{"message":"synthetic"}}`), "could not read this recording"},
		{say(402, `{"error":{"message":"synthetic"}}`), "HTTP 402"},
		{say(404, `synthetic`), "HTTP 404"},
		{say(200, `{"error":{"message":"synthetic"},"text":"a"}`), "did not return a transcript"},
		{say(200, `{"synthetic":1}`), "did not return a transcript"},
		{say(200, `<html>synthetic`), "did not return a transcript"},
		{say(200, `{"text":"`+strings.Repeat("a", 4<<20)+`"}`), "did not return a transcript"},
	} {
		answer = tc.answer
		if code, body := speak(t, mux, "file", "a.m4a", []byte("sound")); code != 502 || !strings.Contains(body, tc.want) || strings.Contains(body, "synthetic") {
			t.Errorf("wanted %q: %d %.200s", tc.want, code, body)
		}
	}
	s.requestTimeout = 20 * time.Millisecond
	answer = func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		<-r.Context().Done()
	}
	if code, body := speak(t, mux, "file", "a.m4a", []byte("sound")); code != 502 || !strings.Contains(body, errTimeout.Error()) {
		t.Errorf("a slow provider: %d %s", code, body)
	}
}

func TestVoiceModelIsChosen(t *testing.T) {
	s, mux := voiceFixture(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("sent a recording without a voice model")
	})
	// A page from before an update does not know this setting.
	old := map[string]any{"models": map[string][]string{}, "imageModels": []string{}}
	call(t, mux, "PUT", "/api/ai/models", old, 200)
	if got := s.Config().VoiceModel; got != "listener" {
		t.Fatalf("an old page changed the voice model to %q", got)
	}
	old["voiceModel"] = "unknown"
	call(t, mux, "PUT", "/api/ai/models", old, 400)
	old["voiceModel"] = ""
	call(t, mux, "PUT", "/api/ai/models", old, 200)
	if code, body := speak(t, mux, "file", "a.m4a", []byte("sound")); code != 503 {
		t.Fatal(code, body)
	}
}

// OpenRouter works at once, until the owner chooses another model or none.
func TestVoiceModelOfOpenRouter(t *testing.T) {
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	open := func() *Service {
		s, err := New(settingsFor("https://openrouter.ai/api"), store)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(s.Close)
		return s
	}
	s := open()
	if got := s.Config().VoiceModel; got != voiceModels["https://openrouter.ai"] {
		t.Fatalf("no voice model at first: %q", got)
	}
	s.provider.(*bifrostProvider).client.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"data":[{"id":"a"}]}`))}, nil
	})
	mux := http.NewServeMux()
	s.Register(mux)
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{Models: map[string][]string{}, ImageModels: []string{}}, 200)
	if got := open().Config().VoiceModel; got != "" {
		t.Fatalf("a restart turned %q on again", got)
	}
}

func TestListsOfWhatModelsDo(t *testing.T) {
	voices, images := `{"data":[{"id":"both"},{"id":"scribe"}]}`, `not found`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"writer","capabilities":{"image_generation":false}},{"id":"both","capabilities":{"image_generation":false}}]}`)
		case voiceList:
			io.WriteString(w, voices)
		case imageList:
			io.WriteString(w, images)
		}
	}))
	t.Cleanup(server.Close)
	p := newOpenAI(server.URL+"/v1", "synthetic", "", 1<<20, nil)
	t.Cleanup(p.remove)
	list := func() string {
		t.Helper()
		models, err := p.listModels(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(models)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	if got := list(); got != `[{"id":"writer","chat":true,"image":false,"voice":false,"embedding":true},{"id":"both","chat":true,"image":false,"voice":true,"embedding":true},{"id":"scribe","chat":false,"image":false,"voice":true,"embedding":true,"levels":[]}]` {
		t.Error(got)
	}
	// Without a list, the owner knows better than Folio.
	voices = `not found`
	if got := list(); got != `[{"id":"writer","chat":true,"image":false,"voice":true,"embedding":true},{"id":"both","chat":true,"image":false,"voice":true,"embedding":true}]` {
		t.Error(got)
	}
	voices, images = `{"data":[{"id":"scribe"}]}`, `{"data":[{"id":"both"},{"id":"painter"}]}`
	if got := list(); got != `[{"id":"writer","chat":true,"image":false,"voice":false,"embedding":true},{"id":"both","chat":true,"image":true,"voice":false,"embedding":true},{"id":"painter","chat":false,"image":true,"voice":false,"embedding":true,"levels":[]},{"id":"scribe","chat":false,"image":false,"voice":true,"embedding":true,"levels":[]}]` {
		t.Error(got)
	}
}

func TestOpenRouterEmbeddingListPreservesPrice(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"chat-only"}]}`)
		case imageList, voiceList:
			io.WriteString(w, `{"data":[{"id":"chat-only"}]}`)
		case "/v1/embeddings/models":
			io.WriteString(w, `{"data":[{"id":"openai/text-embedding-3-small","context_length":8192,"pricing":{"prompt":"0.00000002","completion":"0"}}]}`)
		}
	}))
	t.Cleanup(server.Close)
	p, _, _ := newBifrostProvider(nil, ProviderProtocolOpenRouter, server.URL+"/v1", "synthetic", "", 1<<20, nil)
	t.Cleanup(p.remove)
	models, err := p.listModels(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var embed *AvailableModel
	for i := range models {
		if models[i].ID == "chat-only" && models[i].Embedding {
			t.Fatalf("chat-only should not have embedding=true: %+v", models[i])
		}
		if models[i].ID == "openai/text-embedding-3-small" {
			embed = &models[i]
		}
	}
	if embed == nil || !embed.Embedding || embed.Window != 8192 || embed.price == nil || embed.price.Read != 0.02 {
		t.Fatalf("unexpected embedding model entry: %+v", embed)
	}
}

// OpenRouter has these lists. When one doesn't come, its models are not known, and a
// guess would offer all chat models for pictures and turn down those that make them.
func TestAListThatOpenRouterDoesNotSend(t *testing.T) {
	for _, missing := range []string{imageList, voiceList} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == missing {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			io.WriteString(w, `{"data":[{"id":"writer"}]}`)
		}))
		t.Cleanup(server.Close)
		p, _, _ := newBifrostProvider(nil, ProviderProtocolOpenRouter, server.URL+"/v1", "synthetic", "", 1<<20, nil)
		t.Cleanup(p.remove)
		if models, err := p.listModels(t.Context()); err == nil {
			t.Errorf("without %s: %+v", missing, models)
		}
	}
}
