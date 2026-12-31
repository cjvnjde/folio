package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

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
	store.SetSemanticSearch(svc.SemanticSearch)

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

	// 4. Synchronously index and verify cross-file batching (both notes embedded in 1 HTTP call).
	svc.IndexSearchNow(t.Context())
	if got := embedCalls.Load(); got != 1 {
		t.Fatalf("expected 1 batched embedding call for 2 short notes, got %d", got)
	}
	beforeCalls := embedCalls.Load()
	// Second pass skips unchanged content_hash.
	svc.IndexSearchNow(t.Context())
	if embedCalls.Load() != beforeCalls {
		t.Fatalf("expected content-hash dedup to skip re-embedding, calls grew %d -> %d", beforeCalls, embedCalls.Load())
	}

	// Lexical SearchContext stays purely lexical (no embedding call, no semantic hits).
	if lex := store.SearchContext(t.Context(), "attention mechanism", ""); len(lex) != 0 {
		t.Fatalf("expected SearchContext to stay purely lexical, got %+v", lex)
	}
	if embedCalls.Load() != beforeCalls {
		t.Fatalf("lexical SearchContext must not call embedding API, calls grew %d -> %d", beforeCalls, embedCalls.Load())
	}

	// Explicit SemanticSearch surfaces cross-lingual English -> Ukrainian hit.
	hits := store.SemanticSearch(t.Context(), "attention mechanism", "")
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

func TestOpenAIAsyncBatchIndexingAndResume(t *testing.T) {
	var uploads, batchesCreated, polls, downloads, syncCalls atomic.Int32
	var uploadedLines []string
	var failBatchWith404 atomic.Bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/files":
			if failBatchWith404.Load() {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			uploads.Add(1)
			if err := r.ParseMultipartForm(4 << 20); err != nil {
				t.Errorf("parse multipart: %v", err)
				w.WriteHeader(400)
				return
			}
			if got := r.FormValue("purpose"); got != "batch" {
				t.Errorf("purpose = %q, want batch", got)
			}
			f, _, err := r.FormFile("file")
			if err != nil {
				t.Errorf("missing file part: %v", err)
				w.WriteHeader(400)
				return
			}
			defer f.Close()
			uploadedLines = nil
			sc := bufio.NewScanner(f)
			for sc.Scan() {
				if line := strings.TrimSpace(sc.Text()); line != "" {
					uploadedLines = append(uploadedLines, line)
				}
			}
			fmt.Fprint(w, `{"id":"file_in_1"}`)

		case r.Method == http.MethodPost && r.URL.Path == "/v1/batches":
			batchesCreated.Add(1)
			var req struct {
				InputFileID      string `json:"input_file_id"`
				Endpoint         string `json:"endpoint"`
				CompletionWindow string `json:"completion_window"`
			}
			_ = json.UnmarshalRead(r.Body, &req)
			if req.InputFileID != "file_in_1" || req.Endpoint != "/v1/embeddings" || req.CompletionWindow != "24h" {
				t.Errorf("unexpected batch create req: %+v", req)
			}
			fmt.Fprint(w, `{"id":"batch_1","status":"validating"}`)

		case r.Method == http.MethodGet && r.URL.Path == "/v1/batches/batch_1":
			n := polls.Add(1)
			if n == 1 {
				fmt.Fprintf(w, `{"id":"batch_1","status":"in_progress","request_counts":{"total":%d,"completed":1,"failed":0}}`, len(uploadedLines))
				return
			}
			fmt.Fprintf(w, `{"id":"batch_1","status":"completed","output_file_id":"file_out_1","request_counts":{"total":%d,"completed":%d,"failed":0}}`, len(uploadedLines), len(uploadedLines))

		case r.Method == http.MethodGet && r.URL.Path == "/v1/files/file_out_1/content":
			downloads.Add(1)
			for i, raw := range uploadedLines {
				var item struct {
					CustomID string `json:"custom_id"`
					Body     struct {
						Input string `json:"input"`
					} `json:"body"`
				}
				_ = json.Unmarshal([]byte(raw), &item)
				vec := []float32{0, 1, 0}
				if strings.Contains(strings.ToLower(item.Body.Input), "attention") {
					vec = []float32{1, 0, 0}
				}
				outLine, _ := json.Marshal(map[string]any{
					"custom_id": item.CustomID,
					"response": map[string]any{
						"status_code": 200,
						"body": map[string]any{
							"data": []map[string]any{{"index": i, "embedding": vec}},
						},
					},
				})
				w.Write(outLine)
				w.Write([]byte("\n"))
			}

		case r.Method == http.MethodPost && r.URL.Path == "/v1/embeddings":
			syncCalls.Add(1)
			var req struct {
				Input []string `json:"input"`
			}
			_ = json.UnmarshalRead(r.Body, &req)
			data := make([]map[string]any, len(req.Input))
			for i, text := range req.Input {
				vec := []float32{0, 1, 0}
				if strings.Contains(strings.ToLower(text), "attention") {
					vec = []float32{1, 0, 0}
				}
				data[i] = map[string]any{"index": i, "embedding": vec}
			}
			_ = json.MarshalWrite(w, map[string]any{"data": data})

		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	for i, note := range []struct{ id, path, text string }{
		{"n1", "Notes/Attention.md", "Self-attention layers scale cleanly."},
		{"n2", "Notes/Soup.md", "Carrots and potatoes in broth."},
		{"n3", "Notes/Garden.md", "Tomatoes love warm sunlight."},
	} {
		op := vault.Operation{Kind: vault.OpKindCreate, OpID: fmt.Sprintf("b-%d", i), DeviceID: "d", DeviceSequence: int64(i + 1), EntityID: note.id, Path: note.path, Text: note.text}
		if _, err := store.Apply(op); err != nil {
			t.Fatal(err)
		}
	}

	svc, err := New(Settings{MaxCalls: 100, MaxOutput: 1 << 20}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	oa := newOpenAI(srv.URL+"/v1", "sk-test", "", 1<<20, nil)
	oa.nativeKind = "openai"
	svc.mu.Lock()
	svc.providers["p_oa"] = &activeProvider{info: ProviderInfo{ID: "p_oa", Name: "openai", Status: ConnectionStatusActive}, url: srv.URL + "/v1", client: oa}
	svc.mu.Unlock()
	svc.indexer.asyncMinChunks = 2
	svc.indexer.batchPollInterval = 5 * time.Millisecond
	svc.setDesiredEmbeddingModel("p_oa::text-embedding-3-small")

	svc.IndexSearchNow(t.Context())
	if uploads.Load() != 1 || batchesCreated.Load() != 1 || downloads.Load() != 1 || syncCalls.Load() != 0 {
		t.Fatalf("expected async batch path, got uploads=%d batches=%d downloads=%d sync=%d",
			uploads.Load(), batchesCreated.Load(), downloads.Load(), syncCalls.Load())
	}
	if hits := svc.SemanticSearch(t.Context(), "attention", ""); len(hits) != 1 || hits[0].ID != "n1" {
		t.Fatalf("expected semantic hit for n1, got %+v", hits)
	}

	// Verify server-restart resume: seed a pending job row and confirm IndexSearchNow polls
	// it to completion without submitting a duplicate batch.
	beforeBatches := batchesCreated.Load()
	polls.Store(1) // next poll returns completed immediately
	manifest := []batchChunkMeta{{EntryID: "n1", ContentHash: "h-resume", ChunkIdx: 0, Excerpt: "resumed"}}
	if err := svc.persistBatchJob(t.Context(), "p_oa::text-embedding-3-small", batchEmbedJob{ID: "batch_1", InputFile: "file_in_1"}, manifest); err != nil {
		t.Fatal(err)
	}
	// Shrink uploadedLines to 1 item for the resumed job.
	uploadedLines = uploadedLines[:1]
	svc.IndexSearchNow(t.Context())
	if batchesCreated.Load() != beforeBatches {
		t.Fatalf("resume should not create a new batch, grew %d -> %d", beforeBatches, batchesCreated.Load())
	}

	// Verify fallback to sync cross-file batching when /v1/files returns 404.
	failBatchWith404.Store(true)
	_, _ = svc.db.Exec(`DELETE FROM ai_search_embeddings`)
	syncBefore := syncCalls.Load()
	svc.IndexSearchNow(t.Context())
	if syncCalls.Load() != syncBefore+1 {
		t.Fatalf("expected fallback to 1 cross-file sync batch call, got %d new sync calls", syncCalls.Load()-syncBefore)
	}
}

func TestGeminiAsyncBatchAndTaskType(t *testing.T) {
	var asyncStarts, asyncPolls, fileDownloads, syncCalls atomic.Int32
	var gotDocTaskType, gotQueryTaskType string
	var gotTexts []string
	var useFileOutput atomic.Bool

	vecFor := func(text string) []float32 {
		if strings.Contains(strings.ToLower(text), "telescope") {
			return []float32{1, 0, 0}
		}
		return []float32{0, 1, 0}
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, ":asyncBatchEmbedContent"):
			asyncStarts.Add(1)
			var req struct {
				Batch struct {
					InputConfig struct {
						Requests struct {
							Requests []struct {
								Request struct {
									TaskType string `json:"taskType"`
									Content  struct {
										Parts []struct {
											Text string `json:"text"`
										} `json:"parts"`
									} `json:"content"`
								} `json:"request"`
							} `json:"requests"`
						} `json:"requests"`
					} `json:"inputConfig"`
				} `json:"batch"`
			}
			body, _ := io.ReadAll(r.Body)
			if err := json.Unmarshal(body, &req); err != nil {
				t.Errorf("unmarshal gemini batch req: %v", err)
			}
			gotTexts = nil
			for i, item := range req.Batch.InputConfig.Requests.Requests {
				if i == 0 {
					gotDocTaskType = item.Request.TaskType
				}
				if len(item.Request.Content.Parts) > 0 {
					gotTexts = append(gotTexts, item.Request.Content.Parts[0].Text)
				}
			}
			fmt.Fprint(w, `{"name":"batches/gem_1","done":false,"metadata":{"state":"BATCH_STATE_PENDING"}}`)

		case r.Method == http.MethodGet && r.URL.Path == "/v1beta/batches/gem_1":
			n := asyncPolls.Add(1)
			if n == 1 {
				fmt.Fprint(w, `{"name":"batches/gem_1","done":false,"metadata":{"state":"BATCH_STATE_RUNNING"}}`)
				return
			}
			if useFileOutput.Load() {
				fmt.Fprint(w, `{"name":"batches/gem_1","done":true,"metadata":{"state":"BATCH_STATE_SUCCEEDED"},"response":{"responsesFile":"files/gem_out_1"}}`)
				return
			}
			inlined := make([]map[string]any, len(gotTexts))
			for i, text := range gotTexts {
				inlined[i] = map[string]any{
					"response": map[string]any{"embedding": map[string]any{"values": vecFor(text)}},
				}
			}
			_ = json.MarshalWrite(w, map[string]any{
				"name":     "batches/gem_1",
				"done":     true,
				"metadata": map[string]any{"state": "BATCH_STATE_SUCCEEDED"},
				"response": map[string]any{"inlinedResponses": map[string]any{"inlinedResponses": inlined}},
			})

		case r.Method == http.MethodGet && r.URL.Path == "/v1beta/files/gem_out_1":
			fileDownloads.Add(1)
			for _, text := range gotTexts {
				line, _ := json.Marshal(map[string]any{
					"response": map[string]any{"embedding": map[string]any{"values": vecFor(text)}},
				})
				w.Write(line)
				w.Write([]byte("\n"))
			}

		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, ":batchEmbedContents"):
			syncCalls.Add(1)
			var req struct {
				Requests []struct {
					TaskType string `json:"taskType"`
				} `json:"requests"`
			}
			_ = json.UnmarshalRead(r.Body, &req)
			if len(req.Requests) > 0 {
				gotQueryTaskType = req.Requests[0].TaskType
			}
			fmt.Fprint(w, `{"embeddings":[{"values":[1,0,0]}]}`)

		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	for i, note := range []struct{ id, path, text string }{
		{"g1", "Notes/Stars.md", "Observing Orion through a telescope."},
		{"g2", "Notes/Bread.md", "Sourdough starter hydration."},
	} {
		op := vault.Operation{Kind: vault.OpKindCreate, OpID: fmt.Sprintf("g-%d", i), DeviceID: "d", DeviceSequence: int64(i + 1), EntityID: note.id, Path: note.path, Text: note.text}
		if _, err := store.Apply(op); err != nil {
			t.Fatal(err)
		}
	}

	svc, err := New(Settings{MaxCalls: 100, MaxOutput: 1 << 20}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()

	gem := newGemini(srv.URL+"/v1beta", "gm-key", "", 1<<20, nil)
	svc.mu.Lock()
	svc.providers["p_gm"] = &activeProvider{info: ProviderInfo{ID: "p_gm", Name: "gemini", Status: ConnectionStatusActive}, url: srv.URL + "/v1beta", client: gem}
	svc.mu.Unlock()
	svc.indexer.asyncMinChunks = 2
	svc.indexer.batchPollInterval = 5 * time.Millisecond
	svc.setDesiredEmbeddingModel("p_gm::gemini-embedding-001")

	// 1. Inline responses mode
	svc.IndexSearchNow(t.Context())
	if asyncStarts.Load() != 1 || gotDocTaskType != "RETRIEVAL_DOCUMENT" {
		t.Fatalf("expected Gemini async batch with RETRIEVAL_DOCUMENT, starts=%d taskType=%q", asyncStarts.Load(), gotDocTaskType)
	}
	if hits := svc.SemanticSearch(t.Context(), "astronomy", ""); len(hits) != 1 || hits[0].ID != "g1" {
		t.Fatalf("expected g1 semantic hit, got %+v", hits)
	}
	if gotQueryTaskType != "RETRIEVAL_QUERY" {
		t.Fatalf("expected RETRIEVAL_QUERY for search query, got %q", gotQueryTaskType)
	}

	// 2. File output mode (responsesFile download)
	useFileOutput.Store(true)
	asyncPolls.Store(0)
	_, _ = svc.db.Exec(`DELETE FROM ai_search_embeddings`)
	svc.IndexSearchNow(t.Context())
	if fileDownloads.Load() != 1 {
		t.Fatalf("expected 1 responsesFile download, got %d", fileDownloads.Load())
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
