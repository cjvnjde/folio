package ai

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"folio/internal/tools"
	"folio/internal/vault"
)

func TestLocalProviderWithoutAPIKeyAndEmbeddings(t *testing.T) {
	var embedCalls atomic.Int32
	ollama := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			if r.Header.Get("Authorization") != "" {
				t.Errorf("local provider without key should not send Authorization, got %q", r.Header.Get("Authorization"))
			}
			fmt.Fprint(w, `{"data":[{"id":"multilingual-e5-small"},{"id":"bge-m3"}]}`)
		case "/v1/embeddings":
			embedCalls.Add(1)
			var req struct {
				Model string   `json:"model"`
				Input []string `json:"input"`
			}
			if err := json.UnmarshalRead(r.Body, &req); err != nil {
				t.Error(err)
			}
			type row struct {
				Index     int       `json:"index"`
				Embedding []float32 `json:"embedding"`
			}
			out := make([]row, len(req.Input))
			for i, text := range req.Input {
				// Map English "attention" and Ukrainian "уваги" to the same semantic axis [1, 0, 0].
				lower := strings.ToLower(text)
				switch {
				case strings.Contains(lower, "attention") || strings.Contains(lower, "уваги") || strings.Contains(lower, "трансформер"):
					out[i] = row{Index: i, Embedding: []float32{1, 0, 0}}
				default:
					out[i] = row{Index: i, Embedding: []float32{0, 1, 0}}
				}
			}
			_ = json.MarshalWrite(w, map[string]any{"data": out})
		default:
			w.WriteHeader(404)
		}
	}))
	defer ollama.Close()

	u, _ := url.Parse(ollama.URL)
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	for i, note := range []struct{ id, path, text string }{
		{"ua", "Notes/Трансформери.md", "# Архітектура трансформерів\n\nМеханізм уваги прискорює інференс на Raspberry Pi."},
		{"cook", "Notes/Soup.md", "# Borscht\n\nBoil beets and cabbage slowly."},
	} {
		op := vault.Operation{Kind: vault.OpKindCreate, OpID: fmt.Sprintf("n-%d", i), DeviceID: "d", DeviceSequence: int64(i + 1), EntityID: note.id, Path: note.path, Text: note.text}
		if _, err := store.Apply(op); err != nil {
			t.Fatal(err)
		}
	}

	svc, err := New(Settings{MaxCalls: 100, MaxOutput: 1 << 20, LocalHosts: []string{u.Host}}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	svc.OnCheckPassword(func(password string) (int, string) {
		if password == "secret" {
			return 200, ""
		}
		return 401, "Wrong password"
	})
	store.SetHybridSearch(svc.HybridSearch)

	mux := http.NewServeMux()
	svc.Register(mux)

	// 1. Add local Ollama provider with empty API key.
	rec := callJSON(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "ollama", URL: ollama.URL + "/v1", Password: "secret",
	})
	if rec.Code != 200 {
		t.Fatalf("add local provider failed (%d): %s", rec.Code, rec.Body.String())
	}
	var cfg Config
	if err := json.Unmarshal(rec.Body.Bytes(), &cfg); err != nil || len(cfg.Providers) != 1 || cfg.Providers[0].Status != ConnectionStatusActive {
		t.Fatalf("unexpected provider config: %+v", cfg)
	}
	pid := cfg.Providers[0].ID

	// 2. Model catalog lists both local models.
	rec = callJSON(t, mux, "GET", "/api/ai/models", nil)
	if rec.Code != 200 {
		t.Fatalf("GET /api/ai/models failed: %d %s", rec.Code, rec.Body.String())
	}
	var cat ModelCatalog
	if err := json.Unmarshal(rec.Body.Bytes(), &cat); err != nil {
		t.Fatal(err)
	}
	if len(cat.Models) != 2 {
		t.Fatalf("expected 2 local models, got %+v", cat.Models)
	}

	// 3. Configure semantic search model via PUT /api/ai/search (no password needed!).
	modelA := pid + "::multilingual-e5-small"
	rec = callJSON(t, mux, "PUT", "/api/ai/search", SearchSettingsInput{SemanticModel: &modelA})
	if rec.Code != 200 {
		t.Fatalf("PUT /api/ai/search failed: %d %s", rec.Code, rec.Body.String())
	}

	// 4. Synchronously index and verify cross-lingual English -> Ukrainian hybrid hit.
	svc.IndexSearchNow(t.Context())
	if embedCalls.Load() == 0 {
		t.Fatal("expected embedding calls")
	}
	beforeCalls := embedCalls.Load()
	// Second pass skips unchanged content_hash.
	svc.IndexSearchNow(t.Context())
	if embedCalls.Load() != beforeCalls {
		t.Fatalf("expected content-hash dedup to skip re-embedding, calls grew %d -> %d", beforeCalls, embedCalls.Load())
	}

	hits := store.SearchContext(t.Context(), "attention mechanism", "")
	if len(hits) != 1 || hits[0].ID != "ua" || !hits[0].Semantic {
		t.Fatalf("expected Ukrainian note surfaced semantically for English query, got %+v", hits)
	}

	// 5. Switching to model B and reverting to model A keeps A's cached vectors instant!
	modelB := pid + "::bge-m3"
	rec = callJSON(t, mux, "PUT", "/api/ai/search", SearchSettingsInput{SemanticModel: &modelB})
	if rec.Code != 200 {
		t.Fatalf("switch to model B failed: %d %s", rec.Code, rec.Body.String())
	}
	// While B hasn't indexed yet, model A stays active.
	st := svc.SearchIndexStatus()
	if st.ActiveModel != modelA || st.DesiredModel != modelB {
		t.Fatalf("expected previous model A to remain active before B finishes, got %+v", st)
	}
	svc.IndexSearchNow(t.Context())
	st = svc.SearchIndexStatus()
	if st.ActiveModel != modelB || len(st.CachedModels) != 2 {
		t.Fatalf("expected both models cached and B active, got %+v", st)
	}

	// Revert to model A -> instant activation!
	rec = callJSON(t, mux, "PUT", "/api/ai/search", SearchSettingsInput{SemanticModel: &modelA})
	if rec.Code != 200 {
		t.Fatalf("revert to model A failed: %d %s", rec.Code, rec.Body.String())
	}
	if got := svc.SearchIndexStatus().ActiveModel; got != modelA {
		t.Fatalf("expected instant revert to model A, got %q", got)
	}

	// Clear model B cache.
	rec = callJSON(t, mux, "DELETE", "/api/ai/search/index?model="+url.QueryEscape(modelB), nil)
	if rec.Code != 200 {
		t.Fatalf("clear model B failed: %d %s", rec.Code, rec.Body.String())
	}
	if got := len(svc.SearchIndexStatus().CachedModels); got != 1 {
		t.Fatalf("expected 1 cached model after clearing B, got %d", got)
	}
}

func TestSearchSettingsCRUDAndEnvPrecedence(t *testing.T) {
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	svc, err := New(Settings{MaxCalls: 100, MaxOutput: 1 << 20}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	svc.OnCheckPassword(func(password string) (int, string) {
		if password == "pw" {
			return 200, ""
		}
		return 401, "Wrong password"
	})

	mux := http.NewServeMux()
	svc.Register(mux)

	// Adding Tavily key without password is rejected.
	rec := callJSON(t, mux, "PUT", "/api/ai/search", SearchSettingsInput{
		WebBackend: SearchBackendTavily, WebKey: "tvly-secret",
	})
	if rec.Code != 401 {
		t.Fatalf("expected 401 without password, got %d", rec.Code)
	}

	// Adding Tavily key with password succeeds and never leaks the raw key.
	rec = callJSON(t, mux, "PUT", "/api/ai/search", SearchSettingsInput{
		WebBackend: SearchBackendTavily, WebKey: "tvly-secret", Password: "pw",
	})
	if rec.Code != 200 {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "tvly-secret") {
		t.Fatal("raw API key leaked in HTTP response")
	}
	if !svc.web.SearchEnabled() {
		t.Fatal("expected WebAccess search enabled after saving Tavily key")
	}

	// Toggling papers off requires no password and hides search_papers.
	off := false
	rec = callJSON(t, mux, "PUT", "/api/ai/search", SearchSettingsInput{PapersEnabled: &off})
	if rec.Code != 200 {
		t.Fatalf("toggle papers off failed: %d %s", rec.Code, rec.Body.String())
	}
	if svc.web.PapersEnabled() {
		t.Fatal("expected papers disabled")
	}

	// Hard kill-switch AI_SEARCH_URL=off cannot be overridden by Settings.
	svcOff, err := New(Settings{MaxCalls: 100, MaxOutput: 1 << 20, Web: tools.WebConfig{SearchURL: tools.NoSearch}}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer svcOff.Close()
	if svcOff.web.SearchEnabled() || svcOff.web.PapersEnabled() {
		t.Fatal("AI_SEARCH_URL=off must keep both web and paper search off")
	}
	if cfg := svcOff.Config(); cfg.Search == nil || !cfg.Search.WebKillSwitch || cfg.Search.PapersEnabled {
		t.Fatalf("unexpected kill-switch view: %+v", cfg.Search)
	}
}

func TestNativeProviderSearchAdapters(t *testing.T) {
	// OpenAI Responses API web_search_preview
	openAISrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/responses" {
			t.Errorf("expected /responses, got %s", r.URL.Path)
		}
		fmt.Fprint(w, `{"output":[{"content":[{"text":"ok","annotations":[{"type":"url_citation","url":"https://example.org/oa","title":"OpenAI Result"}]}]}]}`)
	}))
	defer openAISrv.Close()
	oa := newOpenAI(openAISrv.URL, "sk-test", "", 1<<20, nil)
	oa.nativeKind = "openai"
	res, _, err := oa.searchWithOptions(t.Context(), ModelChoice{Model: "gpt-4.1-mini"}, "test", 5, "", "")
	if err != nil || len(res) != 1 || res[0].URL != "https://example.org/oa" {
		t.Fatalf("openai native search: %+v %v", res, err)
	}

	// Gemini Google Search grounding
	gemSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.URL.Path, ":generateContent") || r.Header.Get("x-goog-api-key") != "gm-key" {
			t.Errorf("unexpected gemini req: %s %v", r.URL.Path, r.Header)
		}
		fmt.Fprint(w, `{"candidates":[{"groundingMetadata":{"groundingChunks":[{"web":{"uri":"https://example.org/gm","title":"Gemini Result"}}]}}]} `)
	}))
	defer gemSrv.Close()
	gm := newOpenAI(gemSrv.URL+"/v1beta/openai", "gm-key", "", 1<<20, nil)
	gm.nativeKind = "gemini"
	res, _, err = gm.searchWithOptions(t.Context(), ModelChoice{Model: "gemini-2.5-flash"}, "test", 5, "", "")
	if err != nil || len(res) != 1 || res[0].URL != "https://example.org/gm" {
		t.Fatalf("gemini native search: %+v %v", res, err)
	}

	// Anthropic web_search_20250305
	anthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/messages" || r.Header.Get("x-api-key") != "an-key" {
			t.Errorf("unexpected anthropic req: %s %v", r.URL.Path, r.Header)
		}
		fmt.Fprint(w, `{"content":[{"type":"web_search_tool_result","content":[{"type":"web_search_result","url":"https://example.org/an","title":"Anthropic Result","page_age":"2026-08-01"}]}]}`)
	}))
	defer anthSrv.Close()
	an := newOpenAI(anthSrv.URL+"/v1", "an-key", "", 1<<20, nil)
	an.nativeKind = "anthropic"
	res, _, err = an.searchWithOptions(t.Context(), ModelChoice{Model: "claude-sonnet-4-5"}, "test", 5, "", "")
	if err != nil || len(res) != 1 || res[0].URL != "https://example.org/an" || res[0].Date != "2026-08-01" {
		t.Fatalf("anthropic native search: %+v %v", res, err)
	}

	// OpenRouter custom engine & mode
	var gotEngine, gotMode string
	orSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Tools []struct {
				Parameters struct {
					Engine string `json:"engine"`
					Mode   string `json:"mode"`
				} `json:"parameters"`
			} `json:"tools"`
		}
		_ = json.UnmarshalRead(r.Body, &body)
		if len(body.Tools) > 0 {
			gotEngine = body.Tools[0].Parameters.Engine
			gotMode = body.Tools[0].Parameters.Mode
		}
		fmt.Fprint(w, `{"choices":[{"message":{"annotations":[{"type":"url_citation","url_citation":{"url":"https://example.org/or","title":"OR Result","content":"Snippet"}}]},"finish_reason":"stop"}]}`)
	}))
	defer orSrv.Close()
	or := newOpenAI(orSrv.URL, "or-key", "", 1<<20, nil)
	or.router = true
	res, _, err = or.searchWithOptions(context.Background(), ModelChoice{Model: "openai/gpt-4o-mini"}, "test", 5, "exa", "deep")
	if err != nil || len(res) != 1 || gotEngine != "exa" || gotMode != "deep" {
		t.Fatalf("openrouter custom options: %+v engine=%q mode=%q err=%v", res, gotEngine, gotMode, err)
	}
}

func callJSON(t *testing.T, h http.Handler, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.MarshalWrite(&buf, body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}
