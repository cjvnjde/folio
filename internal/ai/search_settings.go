package ai

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"

	"folio/internal/secrets"
	"folio/internal/tools"
	"folio/internal/wire"
)

const searchSettingsSchema = `
CREATE TABLE IF NOT EXISTS ai_search_settings (
 singleton INTEGER PRIMARY KEY CHECK (singleton=1),
 web_backend TEXT NOT NULL DEFAULT 'auto',
 web_url TEXT NOT NULL DEFAULT '',
 web_secret BLOB,
 openrouter_engine TEXT NOT NULL DEFAULT '',
 openrouter_mode TEXT NOT NULL DEFAULT '',
 papers_enabled INTEGER NOT NULL DEFAULT 1,
 openalex_secret BLOB,
 s2_secret BLOB,
 semantic_model TEXT NOT NULL DEFAULT '',
 semantic_paused INTEGER NOT NULL DEFAULT 0,
 semantic_active TEXT NOT NULL DEFAULT ''
);`

func ensureSearchSettingsSchema(db *sql.DB) error {
	if _, err := db.Exec(searchSettingsSchema); err != nil {
		return err
	}
	if _, err := ensureColumn(db, "ai_search_settings", "semantic_paused", `INTEGER NOT NULL DEFAULT 0`); err != nil {
		return err
	}
	_, err := ensureColumn(db, "ai_search_settings", "semantic_active", `TEXT NOT NULL DEFAULT ''`)
	return err
}

const (
	secretKindSearchWeb = "search_web"
	secretKindSearchOA  = "search_openalex"
	secretKindSearchS2  = "search_s2"
)

type storedSearchSettings struct {
	webBackend       SearchBackendKind
	webURL           string
	webSecret        []byte
	openRouterEngine string
	openRouterMode   string
	papersEnabled    bool
	openAlexSecret   []byte
	s2Secret         []byte
	semanticModel    string
	semanticPaused   bool // the owner stopped indexing
}

func defaultStoredSearch() storedSearchSettings {
	return storedSearchSettings{
		webBackend:    SearchBackendAuto,
		papersEnabled: true,
	}
}

func validSearchBackend(k SearchBackendKind) bool {
	return slices.Contains([]SearchBackendKind{
		SearchBackendOff, SearchBackendAuto, SearchBackendBrave,
		SearchBackendSearXNG, SearchBackendTavily, SearchBackendExa, SearchBackendOpenRouter,
	}, k)
}

func backendNeedsKey(k SearchBackendKind) bool {
	return k == SearchBackendBrave || k == SearchBackendTavily || k == SearchBackendExa
}

func validOpenRouterEngine(e string) bool {
	return e == "" || e == "parallel" || e == "exa" || e == "native"
}

func validOpenRouterMode(m string) bool {
	return m == "" || m == "fast" || m == "deep"
}

// OnSearchChange registers a listener notified whenever Search settings change (e.g. MCP bridge).
func (s *Service) OnSearchChange(fn func(tools.DynamicSearchConfig)) {
	s.mu.Lock()
	s.onSearchChange = fn
	dyn := s.currentDynamicSearch
	s.mu.Unlock()
	if fn != nil {
		fn(dyn)
	}
}

func (s *Service) openRouterSearchOptions() (engine, mode string, onlyOpenRouter bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.config.Search == nil {
		return "", "", false
	}
	return s.config.Search.OpenRouterEngine, s.config.Search.OpenRouterMode, s.config.Search.WebBackend == SearchBackendOpenRouter
}

func (s *Service) readStoredSearch(ctx context.Context) (storedSearchSettings, error) {
	st := defaultStoredSearch()
	var backend string
	var papersInt int
	err := s.db.QueryRowContext(ctx, `SELECT web_backend, web_url, web_secret, openrouter_engine, openrouter_mode, papers_enabled, openalex_secret, s2_secret, semantic_model, semantic_paused FROM ai_search_settings WHERE singleton=1`).Scan(
		&backend, &st.webURL, &st.webSecret, &st.openRouterEngine, &st.openRouterMode, &papersInt, &st.openAlexSecret, &st.s2Secret, &st.semanticModel, &st.semanticPaused,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	st.webBackend = SearchBackendKind(backend)
	if !validSearchBackend(st.webBackend) {
		st.webBackend = SearchBackendAuto
	}
	st.papersEnabled = papersInt != 0
	return st, nil
}

func (s *Service) loadSearchSettings() error {
	st, err := s.readStoredSearch(context.Background())
	if err != nil {
		return err
	}
	// Earlier versions kept the key of a service that was not chosen any more.
	if len(st.webSecret) > 0 && !backendNeedsKey(st.webBackend) {
		if _, err := s.db.Exec(`UPDATE ai_search_settings SET web_secret=NULL WHERE singleton=1`); err != nil {
			return err
		}
		st.webSecret = nil
	}
	// The model that answered the searches goes on with it, while another one is indexed.
	var active string
	if err := s.db.QueryRow(`SELECT semantic_active FROM ai_search_settings WHERE singleton=1`).Scan(&active); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if s.wasComplete(active) {
		s.indexer.activeModel = active
	}
	s.applySearchSettings(st)
	return nil
}

func (s *Service) applySearchSettings(st storedSearchSettings) {
	envURL := strings.TrimSpace(s.envWeb.SearchURL)
	envKey := strings.TrimSpace(s.envWeb.SearchKey)
	envOA := strings.TrimSpace(s.envWeb.PapersKey)
	killSwitch := envURL == tools.NoSearch

	view := SearchSettingsView{
		WebBackend:        st.webBackend,
		WebURL:            st.webURL,
		WebHasKey:         len(st.webSecret) > 0,
		OpenRouterEngine:  st.openRouterEngine,
		OpenRouterMode:    st.openRouterMode,
		PapersEnabled:     st.papersEnabled && !killSwitch,
		PapersOpenAlexKey: len(st.openAlexSecret) > 0,
		PapersOpenAlexEnv: envOA != "",
		PapersS2Key:       len(st.s2Secret) > 0,
		SemanticModel:     st.semanticModel,
	}

	dyn := tools.DynamicSearchConfig{
		Backend:        string(st.webBackend),
		URL:            st.webURL,
		DialContext:    secrets.SafeDialer(s.localHosts),
		PapersDisabled: !st.papersEnabled,
		OpenAlexKey:    envOA,
	}

	if killSwitch {
		view.WebKillSwitch = true
		view.WebFromEnv = true
		view.WebBackend = SearchBackendOff
		view.WebEnvLabel = "Off (AI_SEARCH_URL=off)"
		dyn.Backend = "off"
		dyn.PapersDisabled = true
	} else if envURL != "" {
		view.WebFromEnv = true
		view.WebBackend = SearchBackendSearXNG
		view.WebEnvLabel = "SearXNG"
	} else if envKey != "" {
		view.WebFromEnv = true
		view.WebBackend = SearchBackendBrave
		view.WebEnvLabel = "Brave"
	} else {
		if st.webBackend == SearchBackendSearXNG && st.webURL != "" {
			if cleaned, local, err := secrets.ValidateURL(st.webURL, s.localHosts, true); err == nil {
				dyn.URL = cleaned
				view.WebLocal = local
			} else {
				dyn.URL = ""
			}
		}
		if backendNeedsKey(st.webBackend) && len(st.webSecret) > 0 {
			if plain, err := s.box.Open(secrets.AAD(secretKindSearchWeb, string(st.webBackend), st.webURL), st.webSecret); err == nil {
				dyn.Key = strings.TrimSpace(string(plain))
			} else {
				view.WebIssue = issueKeyMissing
			}
		}
	}

	if envOA == "" && len(st.openAlexSecret) > 0 {
		if plain, err := s.box.Open(secrets.AAD(secretKindSearchOA, "papers", ""), st.openAlexSecret); err == nil {
			dyn.OpenAlexKey = strings.TrimSpace(string(plain))
		} else {
			view.PapersIssue = issueKeyMissing
		}
	}
	if len(st.s2Secret) > 0 {
		if plain, err := s.box.Open(secrets.AAD(secretKindSearchS2, "papers", ""), st.s2Secret); err == nil {
			dyn.SemanticScholarKey = strings.TrimSpace(string(plain))
		} else {
			view.PapersIssue = issueKeyMissing
		}
	}

	s.web.ConfigureSearch(dyn)
	s.setDesiredEmbeddingModel(st.semanticModel, st.semanticPaused)

	s.mu.Lock()
	s.config.Search = &view
	s.currentDynamicSearch = dyn
	cb := s.onSearchChange
	s.mu.Unlock()
	if cb != nil {
		cb(dyn)
	}
}

func (s *Service) hasActiveNativeSearch() bool {
	cfg := s.Config()
	if !cfg.Configured {
		return false
	}
	if cfg.Search != nil {
		switch cfg.Search.WebBackend {
		case SearchBackendOff, SearchBackendBrave, SearchBackendSearXNG, SearchBackendTavily, SearchBackendExa:
			return false
		case SearchBackendOpenRouter:
			_, _, _, ok := s.searchProviderFor(cfg, "", true)
			return ok
		}
	}
	return s.hasSearch()
}

func (s *Service) getSearch(w http.ResponseWriter, r *http.Request) {
	cfg := s.Config()
	view := SearchSettingsView{WebBackend: SearchBackendAuto, PapersEnabled: true}
	if cfg.Search != nil {
		view = *cfg.Search
	}
	wire.Write(w, http.StatusOK, SearchStatusResponse{
		Settings: view,
		Index:    s.SearchIndexStatus(),
	})
}

func (s *Service) planSearchUpdate(cur storedSearchSettings, in SearchSettingsInput) (next storedSearchSettings, needPassword bool, status int, msg string) {
	next = cur
	envURL := strings.TrimSpace(s.envWeb.SearchURL)
	envKey := strings.TrimSpace(s.envWeb.SearchKey)
	envOA := strings.TrimSpace(s.envWeb.PapersKey)
	webLocked := envURL != "" || envKey != ""

	// 1. Web search settings (unless overridden by server environment).
	if !webLocked && in.WebBackend != "" {
		if !validSearchBackend(in.WebBackend) {
			return next, false, 400, "Unsupported web search provider."
		}
		backendChanged := in.WebBackend != cur.webBackend
		next.webBackend = in.WebBackend
		if backendChanged {
			next.webSecret = nil // a key is for one service only
		}

		webKey := strings.TrimSpace(in.WebKey)
		if webKey != "" && (len(webKey) > 4096 || strings.IndexFunc(webKey, unicode.IsControl) != -1) {
			return next, false, 400, "Enter a valid search API key."
		}

		switch next.webBackend {
		case SearchBackendSearXNG:
			cleaned, _, vErr := secrets.ValidateURL(in.WebURL, s.localHosts, true)
			if vErr != nil {
				return next, false, 400, vErr.Error()
			}
			if cleaned != cur.webURL || backendChanged {
				needPassword = true
			}
			next.webURL = cleaned
		case SearchBackendBrave, SearchBackendTavily, SearchBackendExa:
			next.webURL = ""
			if webKey != "" {
				needPassword = true
			} else if backendChanged || len(cur.webSecret) == 0 {
				return next, false, 400, "Enter an API key for " + string(next.webBackend) + "."
			}
		case SearchBackendOpenRouter:
			if !validOpenRouterEngine(in.OpenRouterEngine) {
				return next, false, 400, "OpenRouter engine must be parallel, exa, or native."
			}
			if !validOpenRouterMode(in.OpenRouterMode) {
				return next, false, 400, "OpenRouter mode must be fast or deep."
			}
			next.openRouterEngine = in.OpenRouterEngine
			next.openRouterMode = in.OpenRouterMode
		}
	}

	// 2. Academic papers settings.
	if in.PapersEnabled != nil {
		if envURL == tools.NoSearch && *in.PapersEnabled {
			return next, false, 400, "Search is disabled on the server (AI_SEARCH_URL=off)."
		}
		next.papersEnabled = *in.PapersEnabled
	}
	oaKey := strings.TrimSpace(in.OpenAlexKey)
	if oaKey != "" && (len(oaKey) > 4096 || strings.IndexFunc(oaKey, unicode.IsControl) != -1) {
		return next, false, 400, "Enter a valid OpenAlex API key."
	}
	if oaKey != "" && envOA == "" {
		needPassword = true
	}
	s2Key := strings.TrimSpace(in.SemanticScholarKey)
	if s2Key != "" && (len(s2Key) > 4096 || strings.IndexFunc(s2Key, unicode.IsControl) != -1) {
		return next, false, 400, "Enter a valid Semantic Scholar API key."
	}
	if s2Key != "" {
		needPassword = true
	}

	// 3. Semantic vault search model (independent of chat models).
	if in.SemanticModel != nil {
		model := strings.TrimSpace(*in.SemanticModel)
		if model != "" {
			if _, _, err := s.providerFor(model); err != nil {
				return next, false, 400, "Selected semantic search provider is not active."
			}
		}
		if model != cur.semanticModel {
			next.semanticPaused = false
		}
		next.semanticModel = model
	}

	return next, needPassword, 0, ""
}

func (s *Service) putSearch(w http.ResponseWriter, r *http.Request) {
	if !s.canManage {
		refuse(w, errDisabled)
		return
	}
	var in SearchSettingsInput
	if !wire.Read(w, r, &in, 32<<10) {
		return
	}

	cur, err := s.readStoredSearch(r.Context())
	if err != nil {
		wire.Fail(w, 500, "Could not read search settings.")
		return
	}

	_, needPassword, status, msg := s.planSearchUpdate(cur, in)
	if status != 0 {
		wire.Fail(w, status, msg)
		return
	}
	if needPassword && !s.requirePassword(w, in.Password) {
		return
	}

	s.saving.Lock()
	defer s.saving.Unlock()

	// Re-read inside the save lock so concurrent updates never clobber keys or toggles.
	cur, err = s.readStoredSearch(r.Context())
	if err != nil {
		wire.Fail(w, 500, "Could not read search settings.")
		return
	}
	next, needPasswordNow, status, msg := s.planSearchUpdate(cur, in)
	if status != 0 {
		wire.Fail(w, status, msg)
		return
	}
	if needPasswordNow && !needPassword {
		wire.Fail(w, 409, "Search settings changed; try again.")
		return
	}

	envURL := strings.TrimSpace(s.envWeb.SearchURL)
	envKey := strings.TrimSpace(s.envWeb.SearchKey)
	envOA := strings.TrimSpace(s.envWeb.PapersKey)
	webLocked := envURL != "" || envKey != ""
	oaKey := strings.TrimSpace(in.OpenAlexKey)
	s2Key := strings.TrimSpace(in.SemanticScholarKey)

	// Seal any newly supplied credentials.
	if !webLocked && backendNeedsKey(next.webBackend) && strings.TrimSpace(in.WebKey) != "" {
		sealed, err := s.box.Seal(secrets.AAD(secretKindSearchWeb, string(next.webBackend), next.webURL), []byte(strings.TrimSpace(in.WebKey)))
		if err != nil {
			wire.Fail(w, 500, "Could not encrypt the search API key.")
			return
		}
		next.webSecret = sealed
	}
	if envOA == "" {
		if in.ClearOpenAlexKey {
			next.openAlexSecret = nil
		} else if oaKey != "" {
			sealed, err := s.box.Seal(secrets.AAD(secretKindSearchOA, "papers", ""), []byte(oaKey))
			if err != nil {
				wire.Fail(w, 500, "Could not encrypt the OpenAlex API key.")
				return
			}
			next.openAlexSecret = sealed
		}
	}
	if in.ClearS2Key {
		next.s2Secret = nil
	} else if s2Key != "" {
		sealed, err := s.box.Seal(secrets.AAD(secretKindSearchS2, "papers", ""), []byte(s2Key))
		if err != nil {
			wire.Fail(w, 500, "Could not encrypt the Semantic Scholar API key.")
			return
		}
		next.s2Secret = sealed
	}

	papersInt := 0
	if next.papersEnabled {
		papersInt = 1
	}
	_, err = s.db.ExecContext(r.Context(), `
		INSERT INTO ai_search_settings(singleton, web_backend, web_url, web_secret, openrouter_engine, openrouter_mode, papers_enabled, openalex_secret, s2_secret, semantic_model, semantic_paused)
		VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(singleton) DO UPDATE SET
			web_backend=excluded.web_backend,
			web_url=excluded.web_url,
			web_secret=excluded.web_secret,
			openrouter_engine=excluded.openrouter_engine,
			openrouter_mode=excluded.openrouter_mode,
			papers_enabled=excluded.papers_enabled,
			openalex_secret=excluded.openalex_secret,
			s2_secret=excluded.s2_secret,
			semantic_model=excluded.semantic_model,
			semantic_paused=excluded.semantic_paused`,
		string(next.webBackend), next.webURL, next.webSecret, next.openRouterEngine, next.openRouterMode,
		papersInt, next.openAlexSecret, next.s2Secret, next.semanticModel, next.semanticPaused,
	)
	if err != nil {
		wire.Fail(w, 500, "Could not save search settings.")
		return
	}

	s.applySearchSettings(next)
	cfg := s.Config()
	view := SearchSettingsView{}
	if cfg.Search != nil {
		view = *cfg.Search
	}
	wire.Write(w, http.StatusOK, SearchStatusResponse{
		Settings: view,
		Index:    s.SearchIndexStatus(),
		Config:   &cfg,
	})
}

func (s *Service) testSearch(w http.ResponseWriter, r *http.Request) {
	if !s.canManage {
		refuse(w, errDisabled)
		return
	}
	var in SearchTestInput
	if !wire.Read(w, r, &in, 32<<10) {
		return
	}
	cur, err := s.readStoredSearch(r.Context())
	if err != nil {
		wire.Fail(w, 500, "Could not read search settings.")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	start := time.Now()

	if in.Kind == "papers" {
		if strings.TrimSpace(s.envWeb.SearchURL) == tools.NoSearch {
			wire.Write(w, 200, ConnectionTestResult{OK: false, Error: "Search is turned off on the server (AI_SEARCH_URL=off)."})
			return
		}
		oaKey := strings.TrimSpace(in.OpenAlexKey)
		s2Key := strings.TrimSpace(in.SemanticScholarKey)
		if oaKey == "" {
			if envOA := strings.TrimSpace(s.envWeb.PapersKey); envOA != "" {
				oaKey = envOA
			} else if len(cur.openAlexSecret) > 0 {
				if plain, err := s.box.Open(secrets.AAD(secretKindSearchOA, "papers", ""), cur.openAlexSecret); err == nil {
					oaKey = strings.TrimSpace(string(plain))
				}
			}
		}
		if s2Key == "" && len(cur.s2Secret) > 0 {
			if plain, err := s.box.Open(secrets.AAD(secretKindSearchS2, "papers", ""), cur.s2Secret); err == nil {
				s2Key = strings.TrimSpace(string(plain))
			}
		}
		count, err := s.web.TestPapersAccess(ctx, oaKey, s2Key)
		ms := int(time.Since(start).Milliseconds())
		if err != nil {
			wire.Write(w, 200, ConnectionTestResult{OK: false, LatencyMS: ms, Error: err.Error()})
			return
		}
		wire.Write(w, 200, ConnectionTestResult{OK: true, Count: count, LatencyMS: ms})
		return
	}

	// Web search test.
	envURL := strings.TrimSpace(s.envWeb.SearchURL)
	envKey := strings.TrimSpace(s.envWeb.SearchKey)
	if envURL == tools.NoSearch {
		wire.Write(w, 200, ConnectionTestResult{OK: false, Error: "Web search is turned off on the server (AI_SEARCH_URL=off)."})
		return
	}
	if envURL != "" || envKey != "" {
		cfg := tools.DynamicSearchConfig{Backend: "brave", Key: envKey}
		if envURL != "" {
			cfg = tools.DynamicSearchConfig{Backend: "searxng", URL: envURL}
		}
		results, err := tools.TestSearchBackend(ctx, cfg)
		ms := int(time.Since(start).Milliseconds())
		if err != nil {
			wire.Write(w, 200, ConnectionTestResult{OK: false, LatencyMS: ms, Error: err.Error()})
			return
		}
		wire.Write(w, 200, ConnectionTestResult{OK: true, Count: len(results), LatencyMS: ms})
		return
	}

	backend := cmp.Or(in.WebBackend, cur.webBackend)
	switch backend {
	case SearchBackendOff:
		wire.Write(w, 200, ConnectionTestResult{OK: false, Error: "Web search is turned off."})
		return
	case SearchBackendAuto, SearchBackendOpenRouter:
		cfg := s.Config()
		preferred := cmp.Or(cfg.Cheap.Model, cfg.Model)
		_, prov, chosen, ok := s.searchProviderFor(cfg, preferred, backend == SearchBackendOpenRouter)
		if !ok {
			wire.Write(w, 200, ConnectionTestResult{OK: false, Error: "No active AI provider supports native web search."})
			return
		}
		_, raw := splitModel(chosen)
		model := ModelChoice{raw, quickEffort(cfg, chosen, "none", "minimal", "low")}
		engine := cmp.Or(strings.TrimSpace(in.OpenRouterEngine), cur.openRouterEngine)
		mode := cmp.Or(strings.TrimSpace(in.OpenRouterMode), cur.openRouterMode)
		results, _, err := prov.searchWithOptions(ctx, model, "Folio markdown notes", 5, engine, mode)
		ms := int(time.Since(start).Milliseconds())
		if err != nil {
			wire.Write(w, 200, ConnectionTestResult{OK: false, LatencyMS: ms, Error: err.Error()})
			return
		}
		wire.Write(w, 200, ConnectionTestResult{OK: true, Count: len(results), LatencyMS: ms})
		return
	case SearchBackendSearXNG:
		targetURL := cmp.Or(strings.TrimSpace(in.WebURL), cur.webURL)
		cleaned, _, vErr := secrets.ValidateURL(targetURL, s.localHosts, true)
		if vErr != nil {
			wire.Fail(w, 400, vErr.Error())
			return
		}
		if cleaned != cur.webURL {
			if !s.requirePassword(w, in.Password) {
				return
			}
		}
		results, err := tools.TestSearchBackend(ctx, tools.DynamicSearchConfig{
			Backend:     "searxng",
			URL:         cleaned,
			DialContext: secrets.SafeDialer(s.localHosts),
		})
		ms := int(time.Since(start).Milliseconds())
		if err != nil {
			wire.Write(w, 200, ConnectionTestResult{OK: false, LatencyMS: ms, Error: err.Error()})
			return
		}
		wire.Write(w, 200, ConnectionTestResult{OK: true, Count: len(results), LatencyMS: ms})
		return
	case SearchBackendBrave, SearchBackendTavily, SearchBackendExa:
		key := strings.TrimSpace(in.WebKey)
		if key == "" && backend == cur.webBackend && len(cur.webSecret) > 0 {
			plain, err := s.box.Open(secrets.AAD(secretKindSearchWeb, string(cur.webBackend), cur.webURL), cur.webSecret)
			if err == nil {
				key = strings.TrimSpace(string(plain))
			}
		} else if key != "" {
			if !s.requirePassword(w, in.Password) {
				return
			}
		}
		if key == "" {
			wire.Fail(w, 400, "Enter an API key to test "+string(backend)+".")
			return
		}
		results, err := tools.TestSearchBackend(ctx, tools.DynamicSearchConfig{
			Backend:     string(backend),
			Key:         key,
			DialContext: secrets.SafeDialer(s.localHosts),
		})
		ms := int(time.Since(start).Milliseconds())
		if err != nil {
			wire.Write(w, 200, ConnectionTestResult{OK: false, LatencyMS: ms, Error: err.Error()})
			return
		}
		wire.Write(w, 200, ConnectionTestResult{OK: true, Count: len(results), LatencyMS: ms})
		return
	default:
		wire.Fail(w, 400, "Unsupported web search provider.")
	}
}

func (s *Service) getSearchEstimate(w http.ResponseWriter, r *http.Request) {
	estimate, err := s.estimateIndex(r.Context(), strings.TrimSpace(r.URL.Query().Get("model")), r.URL.Query().Get("force") == "1")
	if errors.Is(err, errEmbedder) {
		wire.Fail(w, 400, "Selected semantic search provider is not active.")
		return
	}
	if err != nil {
		wire.Fail(w, 500, "Could not estimate the size of the index.")
		return
	}
	wire.Write(w, http.StatusOK, estimate)
}

func (s *Service) postSearchReindex(w http.ResponseWriter, r *http.Request) {
	if !s.canManage {
		refuse(w, errDisabled)
		return
	}
	force := r.URL.Query().Get("force") == "1"
	if err := s.ReindexSearch(r.Context(), force); err != nil {
		wire.Fail(w, 500, "Could not start indexing.")
		return
	}
	wire.Write(w, http.StatusOK, s.SearchIndexStatus())
}

func (s *Service) deleteSearchReindex(w http.ResponseWriter, r *http.Request) {
	if !s.canManage {
		refuse(w, errDisabled)
		return
	}
	if err := s.CancelSearchReindex(); err != nil {
		wire.Fail(w, 500, "Could not stop indexing for good. It goes on after a restart of the server.")
		return
	}
	wire.Write(w, http.StatusOK, s.SearchIndexStatus())
}

func (s *Service) deleteSearchIndex(w http.ResponseWriter, r *http.Request) {
	if !s.canManage {
		refuse(w, errDisabled)
		return
	}
	model := strings.TrimSpace(r.URL.Query().Get("model"))
	if err := s.ClearSearchIndex(r.Context(), model); err != nil {
		wire.Fail(w, 500, "Could not clear cached search embeddings.")
		return
	}
	wire.Write(w, http.StatusOK, s.SearchIndexStatus())
}
