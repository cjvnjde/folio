package ai

import (
	"bytes"
	"encoding/json/v2"
	"io"
	"net/http"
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
	call(t, mux, "POST", "/api/ai/images", imageRequest{Prompt: "unset"}, 503)
	raw := call(t, mux, "GET", "/api/ai/models", nil, 200)
	var result struct {
		Config config           `json:"config"`
		Models []availableModel `json:"models"`
	}
	want := []availableModel{
		{ID: "draft", Chat: true, Levels: []string{"low", "high"}},
		{ID: "studio/v2", Chat: true, Image: true},
		{ID: "palette", Image: true},
		{ID: "fast", Chat: true, Image: true, Levels: []string{}},
	}
	if json.Unmarshal(raw, &result) != nil || !result.Config.Configured || !reflect.DeepEqual(result.Models, want) || bytes.Contains(raw, []byte("synthetic")) || lookups.Load() != 1 {
		t.Fatalf("incorrect or unsafe catalog: %s", raw)
	}
	choices := modelSettings{
		Model: "draft", DefaultEffort: "high",
		Models:     map[string][]string{"draft": {"high"}, "studio/v2": {"custom"}},
		ImageModel: "studio/v2", ImageModels: []string{"palette", "studio/v2"},
	}
	raw = call(t, mux, "PUT", "/api/ai/models", choices, 200)
	var saved config
	if json.Unmarshal(raw, &saved) != nil || !reflect.DeepEqual(saved.modelSettings, choices) || !reflect.DeepEqual(s.Config(), saved) {
		t.Fatalf("settings did not update session: %s", raw)
	}
	removed.Store(true)
	call(t, mux, "PUT", "/api/ai/models", choices, 400)
	if !reflect.DeepEqual(s.Config(), saved) {
		t.Fatal("failed provider revalidation changed settings")
	}
	before := lookups.Load()
	restarted, err := New("", store)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	if !reflect.DeepEqual(restarted.Config(), saved) || before != lookups.Load() {
		t.Fatal("restart lost model choices or required a live provider")
	}
	t.Setenv("AI_BASE_URL", "https://another.invalid/v1")
	changed, err := New("", store)
	if err != nil {
		t.Fatal(err)
	}
	defer changed.Close()
	if cfg := changed.Config(); !cfg.Configured || cfg.Model != "" || cfg.ImageModel != "" {
		t.Fatalf("transferred model access to another provider: %+v", cfg)
	}
	call(t, mux, "PUT", "/api/ai/models", modelSettings{}, 200)
	call(t, mux, "POST", "/api/ai/runs", snapshot("disabled", "one two"), 400)
	call(t, mux, "POST", "/api/ai/images", imageRequest{Model: "palette", Prompt: "paint"}, 503)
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
	for _, invalid := range []modelSettings{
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
	call(t, mux, "PUT", "/api/ai/models", modelSettings{
		Model: "writer", Models: map[string][]string{"writer": {"quick"}},
		ImageModel: "draw", ImageModels: []string{"draw"},
	}, 200)
	q := snapshot("disabled", "one two")
	q.ReasoningEffort = "deep"
	call(t, mux, "POST", "/api/ai/runs", q, 400)
	q.Model, q.ReasoningEffort = "manual", ""
	call(t, mux, "POST", "/api/ai/runs", q, 400)
	call(t, mux, "POST", "/api/ai/images", imageRequest{Model: "manual", Prompt: "paint"}, 400)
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
