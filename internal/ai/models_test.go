package ai

import (
	"bytes"
	"encoding/json/v2"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
)

func TestModelSettings(t *testing.T) {
	var lookups atomic.Int32
	var removed atomic.Bool
	s, store, mux := modelFixture(t, func(w http.ResponseWriter, r *http.Request) {
		lookups.Add(1)
		if r.Method != "GET" || r.URL.RequestURI() != "/v1/models" || r.Header.Get("Authorization") != "Bearer synthetic" {
			t.Error("unexpected model discovery request")
			w.WriteHeader(403)
			return
		}
		if removed.Load() {
			io.WriteString(w, `{"data":[{"id":"studio/v2"}]}`)
			return
		}
		io.WriteString(w, `{"data":[
			{"id":"draft","reasoning_efforts":["low","high"],"capabilities":{"image_generation":false}},
			{"id":"studio/v2","owned_by":"synthetic"},
			{"id":"palette","capabilities":{"chat":false,"image_generation":true}},
			{"id":"fast","supported_reasoning_efforts":[]}
		]}`)
	})
	if cfg := s.Config(); !cfg.Configured || cfg.Model != "" || cfg.ImageModel != "" || len(cfg.Models)+len(cfg.ImageModels) != 0 || lookups.Load() != 0 {
		t.Fatalf("model selection or discovery without owner action: %+v", cfg)
	}
	call(t, mux, "POST", "/api/ai/runs", snapshot("unset", "one two"), 400)
	call(t, mux, "POST", "/api/ai/images", ImageRequest{Prompt: "unset"}, 503)
	raw := call(t, mux, "GET", "/api/ai/models", nil, 200)
	var result struct {
		Config Config           `json:"config"`
		Models []AvailableModel `json:"models"`
	}
	want := []AvailableModel{
		{ID: "draft", Chat: true, Voice: true, Embedding: true, Levels: []string{"low", "high"}},
		{ID: "studio/v2", Chat: true, Image: true, Voice: true, Embedding: true},
		{ID: "palette", Image: true, Voice: true, Embedding: true},
		{ID: "fast", Chat: true, Image: true, Voice: true, Embedding: true, Levels: []string{}},
	}
	if json.Unmarshal(raw, &result) != nil || !result.Config.Configured || !reflect.DeepEqual(result.Models, want) || bytes.Contains(raw, []byte("synthetic")) || lookups.Load() != 1 {
		t.Fatalf("incorrect or unsafe catalog: %s", raw)
	}
	choices := ModelSettings{
		Model: "draft", DefaultEffort: "high",
		Models:     map[string][]string{"draft": {"high"}, "studio/v2": {"custom"}},
		Efforts:    map[string]string{"studio/v2": "custom"},
		ImageModel: "studio/v2", ImageModels: []string{"palette", "studio/v2"},
		VoiceModel: "studio/v2",
	}
	raw = call(t, mux, "PUT", "/api/ai/models", choices, 200)
	var saved Config
	if json.Unmarshal(raw, &saved) != nil || !reflect.DeepEqual(saved.ModelSettings, choices) || !reflect.DeepEqual(s.Config(), saved) {
		t.Fatalf("settings did not update session: %s", raw)
	}
	removed.Store(true)
	call(t, mux, "PUT", "/api/ai/models", choices, 400)
	if !reflect.DeepEqual(s.Config(), saved) {
		t.Fatal("failed provider revalidation changed settings")
	}
	before := lookups.Load()
	restarted, err := New(settingsFor(saved.Endpoint), store)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	if !reflect.DeepEqual(restarted.Config(), saved) || before != lookups.Load() {
		t.Fatal("restart lost model choices or required a live provider")
	}
	changed, err := New(settingsFor("https://another.invalid"), store)
	if err != nil {
		t.Fatal(err)
	}
	defer changed.Close()
	if cfg := changed.Config(); !cfg.Configured || cfg.Model != "" || cfg.ImageModel != "" || cfg.VoiceModel != "" {
		t.Fatalf("transferred model access to another provider: %+v", cfg)
	}
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{}, 200)
	call(t, mux, "POST", "/api/ai/runs", snapshot("disabled", "one two"), 400)
	call(t, mux, "POST", "/api/ai/images", ImageRequest{Model: "palette", Prompt: "paint"}, 503)
}

func TestModelAllowlist(t *testing.T) {
	s, _, mux := modelFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			t.Error("disabled model or thinking level reached provider")
		}
		io.WriteString(w, `{"data":[
			{"id":"writer","thinking_levels":["quick","deep"],"capabilities":{"image_generation":false}},
			{"id":"draw","capabilities":{"chat":false}},
			{"id":"plain","capabilities":{"reasoning":false}},
			{"id":"manual"}
		]}`)
	})
	for _, invalid := range []ModelSettings{
		{Model: "unknown", Models: map[string][]string{"unknown": {}}},
		{Model: "draw", Models: map[string][]string{"draw": {}}},
		{Model: "writer", Models: map[string][]string{"writer": {"slow"}}},
		{Model: "writer", Models: map[string][]string{"writer": {"quick"}}, DefaultEffort: "deep"},
		{Model: "plain", Models: map[string][]string{"plain": {"deep"}}},
		{Model: "manual", Models: map[string][]string{"manual": {" "}}},
		{Model: "manual", Models: map[string][]string{"manual": {"low", "low"}}},
		{Model: "manual", Models: map[string][]string{"manual": {"bad\nlevel"}}},
		{Model: "writer", Models: map[string][]string{"manual": {}}},
		{DefaultEffort: "quick"},
		{Model: "plain", Models: map[string][]string{"plain": {}, "writer": {"quick"}}, Efforts: map[string]string{"writer": "deep"}},
		{Model: "plain", Models: map[string][]string{"plain": {}}, Efforts: map[string]string{"writer": "quick"}},
		{ImageModel: "writer", ImageModels: []string{"writer"}},
		{ImageModel: "unknown", ImageModels: []string{"unknown"}},
		{ImageModel: "draw", ImageModels: []string{"draw", "draw"}},
		{ImageModel: "draw", ImageModels: []string{"manual"}},
		{ImageModels: []string{"draw"}},
	} {
		call(t, mux, "PUT", "/api/ai/models", invalid, 400)
	}
	if cfg := s.Config(); cfg.Model != "" || cfg.ImageModel != "" {
		t.Fatal("invalid settings changed the active models")
	}
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model: "writer", Models: map[string][]string{"writer": {"quick"}},
		ImageModel: "draw", ImageModels: []string{"draw"},
	}, 200)
	q := snapshot("disabled", "one two")
	q.ReasoningEffort = "deep"
	call(t, mux, "POST", "/api/ai/runs", q, 400)
	q.Model, q.ReasoningEffort = "manual", ""
	call(t, mux, "POST", "/api/ai/runs", q, 400)
	call(t, mux, "POST", "/api/ai/images", ImageRequest{Model: "manual", Prompt: "paint"}, 400)
}

func TestModelDiscoveryFailure(t *testing.T) {
	var next atomic.Int32
	_, _, mux := modelFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			t.Error("followed provider redirect")
			return
		}
		switch next.Add(1) {
		case 1:
			http.Redirect(w, r, "/private", http.StatusFound)
		case 2:
			http.Error(w, "synthetic", http.StatusUnauthorized)
		case 3:
			io.WriteString(w, `{"data":[{"id":"a"},{"id":"a"}]}`)
		case 4:
			io.WriteString(w, `{"data":[{"id":"a"}]}`+strings.Repeat(" ", 4<<20))
		case 5:
			io.WriteString(w, `{"data":[{"id":"a\n"}]}`)
		case 6:
			io.WriteString(w, `{"data":[]}`)
		case 7:
			io.WriteString(w, `{"error":{"message":"synthetic"}}`)
		}
	})
	for range 7 {
		raw := call(t, mux, "GET", "/api/ai/models", nil, 502)
		if !bytes.Contains(raw, []byte(`"error"`)) || bytes.Contains(raw, []byte("synthetic")) {
			t.Fatalf("missing or unsafe model discovery error: %s", raw)
		}
	}
}

func TestInvalidModelSettings(t *testing.T) {
	_, _, mux := modelFixture(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("malformed settings reached provider")
	})
	for _, raw := range []string{
		`null`, `[]`, `{}`, `{"models":null,"imageModels":[]}`, `{"models":{},"imageModels":null}`,
		`{"models":{"a":"low"},"imageModels":[]}`, `{"models":{"a":[],"a":["low"]},"imageModels":[]}`,
		`{"models":{},"imageModels":[],"endpoint":"https://untrusted.invalid"}`,
	} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("PUT", "/api/ai/models", strings.NewReader(raw)))
		if w.Code != 400 {
			t.Errorf("accepted malformed model settings %s: %d", raw, w.Code)
		}
	}
}

func TestAllowedThinkingLevels(t *testing.T) {
	var calls atomic.Int32
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls.Add(1)
		if in.Model != "synthetic-model" || in.ReasoningEffort == nil || *in.ReasoningEffort != "medium" {
			t.Errorf("wrong thinking settings: %+v", in)
		}
		sendChunks(w, "answer")
	})
	data, err := json.Marshal(s.Config())
	if err != nil || !bytes.Contains(data, []byte(`"synthetic-model":["low","medium"]`)) || !bytes.Contains(data, []byte(`"fast":[]`)) {
		t.Fatalf("missing model choices: %s: %v", data, err)
	}
	q := snapshot("model", "one two")
	for _, invalid := range [][2]string{{"unknown", ""}, {"", "high"}, {"other-model", "medium"}, {"fast", "high"}, {"fast", "bogus"}} {
		q.Model, q.ReasoningEffort = invalid[0], invalid[1]
		call(t, mux, "POST", "/api/ai/runs", q, 400)
	}
	q.Model, q.ReasoningEffort = "", "medium"
	if _, e := runEvents(t, mux, q); e.Error != "" || e.Reply != "answer" || calls.Load() != 1 {
		t.Fatalf("wrong provider invocation: %+v", e)
	}
}

func TestDefaultReasoningEffort(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		effort := "unset"
		if in.ReasoningEffort != nil {
			effort = *in.ReasoningEffort
		}
		sendChunks(w, effort)
	})
	s.config.DefaultEffort = "medium"
	s.config.Models["careful"] = []string{"low", "high"}
	s.config.Efforts = map[string]string{"careful": "high"}
	for _, tc := range []struct{ model, effort, want string }{
		{"", "", "medium"},
		{"synthetic-model", "", "medium"},
		{"", "low", "low"},
		{"fast", "", "unset"},
		{"careful", "", "high"},
		{"careful", "low", "low"},
	} {
		q := snapshot("default-"+tc.model+"-"+tc.effort, "one two")
		q.Model, q.ReasoningEffort = tc.model, tc.effort
		if _, e := runEvents(t, mux, q); e.Reply != tc.want {
			t.Errorf("model %q, effort %q: got %+v, want %q", tc.model, tc.effort, e, tc.want)
		}
	}
}

// Requests read a snapshot of the settings while others change them.
func TestTakingModelsAwayLeavesSnapshotsAlone(t *testing.T) {
	before := ModelSettings{
		Model:   "p_a::m",
		Models:  map[string][]string{"p_a::m": {}, "p_b::m": {"high"}},
		Efforts: map[string]string{"p_b::m": "high"},
	}
	after := pruneModels(before, func(ref string) bool { return ref == "p_b::m" })
	if after.Model != "p_b::m" || after.DefaultEffort != "high" || len(after.Efforts) != 0 {
		t.Errorf("wrong default model: %+v", after)
	}
	if len(before.Models) != 2 || before.Efforts["p_b::m"] != "high" {
		t.Errorf("changed the snapshot: %+v", before)
	}
}
