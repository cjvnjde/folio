package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/mcpclient"
	"folio/internal/secrets"
	"folio/internal/vault"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestCustomDialerIgnoresEnvProxy(t *testing.T) {
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:1")
	p := newOpenAI("https://api.example.com/v1", "k", "", 0, func(context.Context, string, string) (net.Conn, error) {
		return nil, io.EOF
	})
	tr, ok := p.client.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("expected *http.Transport, got %T", p.client.Transport)
	}
	if tr.Proxy != nil {
		t.Fatal("custom dialer transport must disable environment proxies")
	}
}

func hostPortOf(t *testing.T, rawURL string) string {
	t.Helper()
	u, err := url.Parse(rawURL)
	if err != nil {
		t.Fatal(err)
	}
	return u.Host
}

func mockPassword(secret string) PasswordCheck {
	return func(pw string) (int, string) {
		if pw == "rate-limit" {
			return http.StatusTooManyRequests, "Too many attempts. Wait a minute."
		}
		if pw != secret {
			return http.StatusUnauthorized, "Incorrect password"
		}
		return http.StatusOK, ""
	}
}

func TestMultiProviderRoutingAndPartialOutage(t *testing.T) {
	var hitsA, hitsB atomic.Int32
	var gotModelA, gotModelB string
	var downB atomic.Bool

	srvA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer key-a" {
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"gemini-flash"},{"id":"gemini-image"}]}`)
		case "/v1/chat/completions":
			var req struct {
				Model string `json:"model"`
			}
			_ = json.UnmarshalRead(r.Body, &req)
			gotModelA = req.Model
			hitsA.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			sendChunks(w, "🌞 🌊")
		case "/v1/images/models", "/v1/audio/transcriptions/models":
			http.NotFound(w, r)
		default:
			w.WriteHeader(404)
		}
	}))
	defer srvA.Close()

	srvB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if downB.Load() {
			w.WriteHeader(503)
			return
		}
		if r.Header.Get("Authorization") != "Bearer key-b" {
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/v1/models":
			io.WriteString(w, `{"data":[{"id":"claude-sonnet"}]}`)
		case "/v1/chat/completions":
			var req struct {
				Model string `json:"model"`
			}
			_ = json.UnmarshalRead(r.Body, &req)
			gotModelB = req.Model
			hitsB.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			sendChunks(w, "hello from proxy")
		case "/v1/images/models", "/v1/audio/transcriptions/models":
			http.NotFound(w, r)
		default:
			w.WriteHeader(404)
		}
	}))
	defer srvB.Close()

	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	s, err := New(Settings{
		Providers: []ProviderConfig{
			{Name: "aistudio", URL: srvA.URL + "/v1", Key: "key-a"},
			{Name: "proxy", URL: srvB.URL + "/v1", Key: "key-b"},
		},
		Secrets:   secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:  32,
		MaxOutput: 64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	s.pause = time.Millisecond
	s.remark = 0
	defer s.Close()

	mux := http.NewServeMux()
	s.Register(mux)

	// GET /api/ai/models returns models from both providers with qualified IDs.
	raw := call(t, mux, "GET", "/api/ai/models", nil, 200)
	var cat ModelCatalog
	if err := json.Unmarshal(raw, &cat); err != nil {
		t.Fatal(err)
	}
	if len(cat.Models) != 3 || len(cat.Problems) != 0 {
		t.Fatalf("unexpected catalog: %+v", cat)
	}
	if bytes.Contains(raw, []byte("key-a")) || bytes.Contains(raw, []byte("key-b")) {
		t.Fatalf("API key leaked in catalog: %s", raw)
	}

	// Enable models from both providers: Default on proxy, Cheap + Words on aistudio.
	choices := ModelSettings{
		Model: "env_proxy::claude-sonnet",
		Models: map[string][]string{
			"env_proxy::claude-sonnet":   {},
			"env_aistudio::gemini-flash": {},
		},
		Cheap:       ModelChoice{Model: "env_aistudio::gemini-flash"},
		WordsModel:  "env_aistudio::gemini-flash",
		ImageModels: []string{},
	}
	call(t, mux, "PUT", "/api/ai/models", choices, 200)

	// Emoji uses Cheap (aistudio) and sends raw "gemini-flash".
	call(t, mux, "POST", "/api/ai/emoji", EmojiRequest{Query: "sun"}, 200)
	if hitsA.Load() != 1 || gotModelA != "gemini-flash" {
		t.Fatalf("expected aistudio hit with raw gemini-flash, got hits=%d model=%q", hitsA.Load(), gotModelA)
	}

	// Direct completion with Default model routes to proxy with raw "claude-sonnet".
	out, err := s.complete(t.Context(), completionRequest{
		Model:    "env_proxy::claude-sonnet",
		Messages: []message{{Role: "user", Content: "hi"}},
	}, nil, nil)
	if err != nil || out.Content != "hello from proxy" || hitsB.Load() != 1 || gotModelB != "claude-sonnet" {
		t.Fatalf("proxy routing failed: out=%q err=%v hitsB=%d modelB=%q", out.Content, err, hitsB.Load(), gotModelB)
	}

	// Partial outage: srvB goes down -> catalog still returns srvA + problem for proxy.
	downB.Store(true)
	raw = call(t, mux, "GET", "/api/ai/models", nil, 200)
	cat = ModelCatalog{}
	if err := json.Unmarshal(raw, &cat); err != nil {
		t.Fatal(err)
	}
	if len(cat.Models) != 2 || len(cat.Problems) != 1 || cat.Problems[0].Name != "proxy" {
		t.Fatalf("expected partial outage report for proxy: %+v", cat)
	}
	// Saving models preserves already-enabled model on offline proxy, while rejecting a new unverified model on it.
	choices.Models["env_aistudio::gemini-image"] = []string{}
	call(t, mux, "PUT", "/api/ai/models", choices, 200)
	bad := choices
	bad.Models = map[string][]string{
		"env_proxy::claude-sonnet":   {},
		"env_proxy::invented-model":  {},
		"env_aistudio::gemini-flash": {},
	}
	call(t, mux, "PUT", "/api/ai/models", bad, 400)
}

func TestSettingsProviderSecurityAndLifecycle(t *testing.T) {
	srv1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			if r.Header.Get("Authorization") != "Bearer secret-one" {
				w.WriteHeader(401)
				return
			}
			io.WriteString(w, `{"data":[{"id":"m1"}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv1.Close()

	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			if r.Header.Get("Authorization") != "Bearer secret-two" {
				w.WriteHeader(401)
				return
			}
			io.WriteString(w, `{"data":[{"id":"m2"}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv2.Close()

	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	localHosts := []string{hostPortOf(t, srv1.URL), hostPortOf(t, srv2.URL)}
	newSvc := func(extraEnv []ProviderConfig) (*Service, *http.ServeMux) {
		s, err := New(Settings{
			Providers:  extraEnv,
			LocalHosts: localHosts,
			Secrets:    secrets.Config{StateDir: filepath.Join(dir, "state")},
			MaxCalls:   32,
			MaxOutput:  64 << 10,
		}, store)
		if err != nil {
			t.Fatal(err)
		}
		s.OnCheckPassword(mockPassword("owner-pass"))
		t.Cleanup(s.Close)
		mux := http.NewServeMux()
		s.Register(mux)
		return s, mux
	}

	s, mux := newSvc(nil)
	if cfg := s.Config(); cfg.Configured || !cfg.CanManage {
		t.Fatalf("expected unconfigured but manageable: %+v", cfg)
	}

	// Non-allowlisted local URL is rejected.
	call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "bad", URL: "http://127.0.0.1:6379/v1", Key: "k", Password: "owner-pass",
	}, 400)
	// Wrong password rejected (401), throttled returns 429.
	call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "proxy", URL: srv1.URL + "/v1", Key: "secret-one", Password: "wrong",
	}, 401)
	call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "proxy", URL: srv1.URL + "/v1", Key: "secret-one", Password: "rate-limit",
	}, 429)

	// Valid add succeeds and never returns key.
	raw := call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "proxy", URL: srv1.URL + "/v1", Key: "secret-one", Password: "owner-pass",
	}, 200)
	if bytes.Contains(raw, []byte("secret-one")) {
		t.Fatalf("secret leaked in response: %s", raw)
	}
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if !cfg.Configured || len(cfg.Providers) != 1 || cfg.Providers[0].Name != "proxy" || !cfg.Providers[0].Local {
		t.Fatalf("unexpected config after add: %+v", cfg)
	}
	pid := cfg.Providers[0].ID

	// Duplicate name (case-insensitive) rejected.
	call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "PROXY", URL: srv2.URL + "/v1", Key: "secret-two", Password: "owner-pass",
	}, 409)

	// Enable model on proxy.
	mID := qualifyModel(pid, "m1")
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model: mID, Models: map[string][]string{mID: {}}, ImageModels: []string{},
	}, 200)

	// Rename works WITHOUT password or key, preserves key decryption and saved models!
	raw = call(t, mux, "PUT", "/api/ai/providers/"+pid, ProviderInput{
		Name: "localcli", URL: srv1.URL + "/v1",
	}, 200)
	cfg = Config{}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.Providers[0].Name != "localcli" || cfg.Model != mID {
		t.Fatalf("rename broke provider or models: %+v", cfg)
	}
	// Catalog still loads with original key after rename.
	call(t, mux, "GET", "/api/ai/models", nil, 200)

	// Changing to a public URL without new key fails 400; without password fails 401; with both succeeds and prunes old models.
	call(t, mux, "PUT", "/api/ai/providers/"+pid, ProviderInput{
		Name: "localcli", URL: "https://other.example/v1", Password: "owner-pass",
	}, 400)
	call(t, mux, "PUT", "/api/ai/providers/"+pid, ProviderInput{
		Name: "localcli", URL: srv2.URL + "/v1", Key: "secret-two",
	}, 401)
	raw = call(t, mux, "PUT", "/api/ai/providers/"+pid, ProviderInput{
		Name: "localcli", URL: srv2.URL + "/v1", Key: "secret-two", Password: "owner-pass",
	}, 200)
	cfg = Config{}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.Model != "" || len(cfg.Models) != 0 {
		t.Fatalf("URL change did not prune old models: %+v", cfg.ModelSettings)
	}

	// Restart with duplicate env provider -> Settings entry is turned off with status=duplicate.
	sDup, _ := newSvc([]ProviderConfig{{Name: "localcli", URL: srv1.URL + "/v1", Key: "secret-one"}})
	foundDup := false
	for _, p := range sDup.Config().Providers {
		if p.ID == pid && p.Status == ConnectionStatusDuplicate {
			foundDup = true
		}
	}
	if !foundDup {
		t.Fatalf("expected Settings provider to be marked duplicate: %+v", sDup.Config().Providers)
	}

	// Remove state/secrets.key and restart -> must NOT silently regenerate key; provider is key_missing.
	keyPath := filepath.Join(dir, "state", "secrets.key")
	if err := os.Remove(keyPath); err != nil {
		t.Fatal(err)
	}
	sMiss, muxMiss := newSvc(nil)
	if _, err := os.Stat(keyPath); !os.IsNotExist(err) {
		t.Fatal("startup must not silently regenerate missing secrets.key")
	}
	if p := sMiss.Config().Providers[0]; p.Status != ConnectionStatusKeyMissing {
		t.Fatalf("expected key_missing status, got %+v", p)
	}
	// Re-entering the key recovers the provider cleanly.
	raw = call(t, muxMiss, "PUT", "/api/ai/providers/"+pid, ProviderInput{
		Name: "localcli", URL: srv2.URL + "/v1", Key: "secret-two",
	}, 200)
	cfg = Config{}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if !cfg.Configured || cfg.Providers[0].Status != ConnectionStatusActive {
		t.Fatalf("expected provider active after key re-entry: %+v", cfg)
	}

	// Delete removes provider.
	raw = call(t, muxMiss, "DELETE", "/api/ai/providers/"+pid, nil, 200)
	cfg = Config{}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.Configured || len(cfg.Providers) != 0 {
		t.Fatalf("expected empty providers after delete: %+v", cfg)
	}
}

func TestMovingAProviderToALocalServerWithoutAKey(t *testing.T) {
	var headers []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headers = append(headers, r.Header.Get("Authorization"))
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, `{"data":[{"id":"m1"}]}`)
	}))
	defer srv.Close()
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	s, err := New(Settings{
		LocalHosts: []string{hostPortOf(t, srv.URL)},
		Secrets:    secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:   32,
		MaxOutput:  64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.OnCheckPassword(mockPassword("owner-pass"))
	mux := http.NewServeMux()
	s.Register(mux)
	call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "moved", URL: "https://one.example.com/v1", Key: "old-key", Password: "owner-pass",
	}, 200)
	saved := s.Config().Providers[0]
	if !saved.HasKey {
		t.Fatalf("doesn't tell that there is a key: %+v", saved)
	}

	// The owner still has to agree to the new address.
	local := srv.URL + "/v1"
	call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{ID: saved.ID, URL: local}, 401)
	call(t, mux, "PUT", "/api/ai/providers/"+saved.ID, ProviderInput{Name: "moved", URL: local}, 401)
	var res ConnectionTestResult
	raw := call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{ID: saved.ID, URL: local, Password: "owner-pass"}, 200)
	if err := json.Unmarshal(raw, &res); err != nil || !res.OK {
		t.Fatalf("test: %+v, %v", res, err)
	}
	call(t, mux, "PUT", "/api/ai/providers/"+saved.ID, ProviderInput{Name: "moved", URL: local, Password: "owner-pass"}, 200)
	if p := s.Config().Providers[0]; p.Status != ConnectionStatusActive || !p.Local || p.HasKey {
		t.Fatalf("not moved: %+v", p)
	}
	call(t, mux, "GET", "/api/ai/models", nil, 200)
	for _, header := range headers {
		if header != "" {
			t.Fatalf("the key of the old address went to the new one: %q", header)
		}
	}
	if len(headers) == 0 {
		t.Fatal("never asked the local server")
	}
}

func TestProtocolChangeKeepsModelsOfTheSameProtocol(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, `{"data":[{"id":"m1"}]}`)
	}))
	defer srv.Close()
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	s, err := New(Settings{
		LocalHosts: []string{hostPortOf(t, srv.URL)},
		Secrets:    secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:   32,
		MaxOutput:  64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.OnCheckPassword(mockPassword("owner-pass"))
	mux := http.NewServeMux()
	s.Register(mux)
	call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "proxy", URL: srv.URL + "/v1", Key: "k", Password: "owner-pass",
	}, 200)
	pid := s.Config().Providers[0].ID
	mID := qualifyModel(pid, "m1")
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model: mID, Models: map[string][]string{mID: {}}, ImageModels: []string{},
	}, 200)

	// All of these speak like OpenAI at this address. The last one is a rename in the
	// form, which leaves the protocol out when it is "auto".
	for _, in := range []ProviderInput{
		{Name: "proxy", Protocol: ProviderProtocolOpenAI},
		{Name: "proxy", Protocol: ProviderProtocolAuto},
		{Name: "renamed"},
	} {
		in.URL = srv.URL + "/v1"
		call(t, mux, "PUT", "/api/ai/providers/"+pid, in, 200)
		if s.Config().Model != mID {
			t.Fatalf("%+v took the models away: %+v", in, s.Config().ModelSettings)
		}
	}
	call(t, mux, "PUT", "/api/ai/providers/"+pid, ProviderInput{
		Name: "renamed", URL: srv.URL + "/v1", Protocol: ProviderProtocolAnthropic,
	}, 200)
	if cfg := s.Config(); cfg.Model != "" || len(cfg.Models) != 0 {
		t.Fatalf("models of another protocol are still on: %+v", cfg.ModelSettings)
	}
}

func TestSettingsMCPServers(t *testing.T) {
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	newSvc := func(envServers []mcpclient.Server) (*Service, *http.ServeMux) {
		s, err := New(Settings{
			Servers:    envServers,
			LocalHosts: []string{"127.0.0.1:9999"},
			Secrets:    secrets.Config{StateDir: filepath.Join(dir, "state")},
			MaxCalls:   32,
			MaxOutput:  64 << 10,
		}, store)
		if err != nil {
			t.Fatal(err)
		}
		s.OnCheckPassword(mockPassword("owner-pass"))
		t.Cleanup(s.Close)
		mux := http.NewServeMux()
		s.Register(mux)
		return s, mux
	}

	_, mux := newSvc([]mcpclient.Server{{Name: "linear", URL: "https://linear.example.invalid/mcp", Token: "env-tok"}})

	// Duplicate with env rejected; non-allowlisted local URL rejected; password required.
	call(t, mux, "POST", "/api/ai/servers", MCPServerInput{
		Name: "Linear", URL: "https://other.example/mcp", Password: "owner-pass",
	}, 409)
	call(t, mux, "POST", "/api/ai/servers", MCPServerInput{
		Name: "local", URL: "http://127.0.0.1:8888/mcp", Password: "owner-pass",
	}, 400)
	call(t, mux, "POST", "/api/ai/servers", MCPServerInput{
		Name: "github", URL: "https://github.example.invalid/mcp/", Token: "gh-tok",
	}, 401)

	// Valid add succeeds, merges with env server, never leaks token.
	raw := call(t, mux, "POST", "/api/ai/servers", MCPServerInput{
		Name: "github", URL: "https://github.example.invalid/mcp/", Token: "gh-tok", Allow: []string{"get_issue"}, Password: "owner-pass",
	}, 200)
	if bytes.Contains(raw, []byte("gh-tok")) || bytes.Contains(raw, []byte("env-tok")) {
		t.Fatalf("token leaked: %s", raw)
	}
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.Servers) != 2 || len(cfg.AllServers) != 2 {
		t.Fatalf("expected 2 merged servers: %+v", cfg)
	}
	var ghID string
	for _, srv := range cfg.AllServers {
		if srv.Name == "github" {
			ghID = srv.ID
			if !srv.HasKey || len(srv.Allow) != 1 || srv.Allow[0] != "get_issue" {
				t.Fatalf("unexpected github server info: %+v", srv)
			}
		}
	}

	// Rename works without password; changing allow or URL requires password.
	call(t, mux, "PUT", "/api/ai/servers/"+ghID, MCPServerInput{
		Name: "gh", URL: "https://github.example.invalid/mcp/", Allow: []string{"get_issue"},
	}, 200)
	call(t, mux, "PUT", "/api/ai/servers/"+ghID, MCPServerInput{
		Name: "gh", URL: "https://github.example.invalid/mcp/", Allow: []string{"get_issue", "delete_repo"},
	}, 401)
	// The token stays until it is removed, which needs no password.
	hasToken := func(raw []byte) bool {
		t.Helper()
		if err := json.Unmarshal(raw, &cfg); err != nil {
			t.Fatal(err)
		}
		i := slices.IndexFunc(cfg.AllServers, func(s ServerInfo) bool { return s.ID == ghID })
		return cfg.AllServers[i].HasKey
	}
	same := MCPServerInput{Name: "gh", URL: "https://github.example.invalid/mcp/", Allow: []string{"get_issue"}}
	if !hasToken(call(t, mux, "PUT", "/api/ai/servers/"+ghID, same, 200)) {
		t.Fatal("the token went without being asked for")
	}
	same.ClearToken = true
	if hasToken(call(t, mux, "PUT", "/api/ai/servers/"+ghID, same, 200)) {
		t.Fatal("the token was not removed")
	}
	same.ClearToken, same.Token = false, "gh-tok"
	if !hasToken(call(t, mux, "PUT", "/api/ai/servers/"+ghID, same, 200)) {
		t.Fatal("no new token")
	}
	// URL change without new token clears the old token (never reuses it on new URL).
	raw = call(t, mux, "PUT", "/api/ai/servers/"+ghID, MCPServerInput{
		Name: "gh", URL: "http://127.0.0.1:9999/mcp", Allow: []string{"get_issue"}, Password: "owner-pass",
	}, 200)
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	for _, srv := range cfg.AllServers {
		if srv.ID == ghID && (srv.HasKey || !srv.Local) {
			t.Fatalf("expected token cleared on URL change and Local=true: %+v", srv)
		}
	}

	// Duplicate name appearing in env on restart disables Settings server in active Servers.
	sDup, _ := newSvc([]mcpclient.Server{{Name: "gh", URL: "https://env.example/mcp"}})
	dupCfg := sDup.Config()
	if len(dupCfg.Servers) != 1 || dupCfg.Servers[0].Source != ProviderSourceEnv {
		t.Fatalf("expected only env server active: %+v", dupCfg.Servers)
	}
	if len(dupCfg.AllServers) != 2 || dupCfg.AllServers[1].Status != ConnectionStatusDuplicate || !strings.Contains(dupCfg.AllServers[1].Issue, "gh") {
		t.Fatalf("expected Settings server marked duplicate: %+v", dupCfg.AllServers)
	}

	// Delete removes Settings server.
	call(t, mux, "DELETE", "/api/ai/servers/"+ghID, nil, 200)
}

func TestLoadModelsWhenAllProvidersInactive(t *testing.T) {
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	stateDir := filepath.Join(dir, "state")
	newSvc := func() (*Service, *http.ServeMux) {
		s, err := New(Settings{
			Secrets:   secrets.Config{StateDir: stateDir},
			MaxCalls:  32,
			MaxOutput: 64 << 10,
		}, store)
		if err != nil {
			t.Fatal(err)
		}
		s.OnCheckPassword(mockPassword("owner-pass"))
		t.Cleanup(s.Close)
		mux := http.NewServeMux()
		s.Register(mux)
		return s, mux
	}

	s1, mux1 := newSvc()
	raw := call(t, mux1, "POST", "/api/ai/providers", ProviderInput{
		Name: "one", URL: "https://one.example.com/v1", Key: "key-one", Password: "owner-pass",
	}, 200)
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	p1 := cfg.Providers[0].ID
	raw = call(t, mux1, "POST", "/api/ai/providers", ProviderInput{
		Name: "two", URL: "https://two.example.com/v1", Key: "key-two", Password: "owner-pass",
	}, 200)
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	var p2 string
	for _, p := range cfg.Providers {
		if p.Name == "two" {
			p2 = p.ID
		}
	}
	if p2 == "" || p2 == p1 {
		t.Fatalf("expected distinct provider two, got p1=%q p2=%q", p1, p2)
	}
	s1.mu.Lock()
	s1.config.Model = qualifyModel(p1, "m1")
	s1.config.Models = map[string][]string{qualifyModel(p1, "m1"): {}}
	saved := s1.config.ModelSettings
	s1.mu.Unlock()
	if _, err := s1.saveModelsLocked(t.Context(), saved); err != nil {
		t.Fatal(err)
	}
	s1.Close()

	// Remove secrets.key so all providers start as key_missing (Configured=false).
	if err := os.Remove(filepath.Join(stateDir, "secrets.key")); err != nil {
		t.Fatal(err)
	}
	s2, mux2 := newSvc()
	if s2.Config().Configured {
		t.Fatal("expected Configured=false when secrets.key is missing")
	}
	if s2.Config().Model != qualifyModel(p1, "m1") {
		t.Fatalf("expected saved model loaded even when inactive, got %q", s2.Config().Model)
	}
	// Deleting provider two must not wipe provider one's saved models.
	call(t, mux2, "DELETE", "/api/ai/providers/"+p2, nil, 200)
	if s2.Config().Model != qualifyModel(p1, "m1") {
		t.Fatalf("expected p1 saved model preserved after deleting p2, got %q", s2.Config().Model)
	}
}

func TestCatalogOfAProviderThatIsDownForAMoment(t *testing.T) {
	var down atomic.Bool
	lists := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/b/models":
			lists++
			io.WriteString(w, `{"data":[{"id":"m"}]}`)
		case r.URL.Path == "/a/models" && !down.Load():
			io.WriteString(w, `{"data":[{"id":"small","context_length":32000,"pricing":{"prompt":"0.000001","completion":"0.000002"}}]}`)
		default:
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	s, err := New(Settings{
		Providers: []ProviderConfig{{Name: "a", URL: srv.URL + "/a", Key: "k"}, {Name: "b", URL: srv.URL + "/b", Key: "k"}},
		Secrets:   secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:  32,
		MaxOutput: 64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)

	// It was never there, so an answer asks for its list again after an hour, not a day.
	down.Store(true)
	call(t, mux, "GET", "/api/ai/models", nil, 200)
	if s.window(t.Context(), "env_a::small") != usualWindow {
		t.Fatal("knows a model that was never listed")
	}
	down.Store(false)
	asked := lists
	if s.window(t.Context(), "env_a::small") != usualWindow || lists != asked {
		t.Errorf("asked for the lists %d more times within an hour", lists-asked)
	}
	s.mu.Lock()
	s.asked = time.Now().Add(-61 * time.Minute)
	s.mu.Unlock()
	known := func(when string) {
		t.Helper()
		if window, price := s.window(t.Context(), "env_a::small"), s.priceOf(t.Context(), "env_a::small"); window != 32_000 || price == nil {
			t.Errorf("%s: window %d, price %v", when, window, price)
		}
	}
	known("an hour later")

	down.Store(true)
	call(t, mux, "GET", "/api/ai/models", nil, 200)
	known("down again")
}

func TestModelsOfProvidersThatAreOffAreKept(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, `{"data":[{"id":"m"}]}`)
	}))
	defer srv.Close()
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	keyFile := filepath.Join(dir, "key")
	start := func(localHosts ...string) (*Service, *http.ServeMux) {
		s, err := New(Settings{
			BaseURL: srv.URL + "/v1", KeyFile: keyFile,
			Providers: []ProviderConfig{
				{Name: "main", URL: srv.URL + "/v1", Key: "k"},
				{Name: "work", URL: srv.URL + "/v1", KeyFile: keyFile},
			},
			LocalHosts: localHosts,
			Secrets:    secrets.Config{StateDir: filepath.Join(dir, "state")},
			MaxCalls:   32,
			MaxOutput:  64 << 10,
		}, store)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(s.Close)
		s.OnCheckPassword(mockPassword("owner-pass"))
		mux := http.NewServeMux()
		s.Register(mux)
		return s, mux
	}

	if err := os.WriteFile(keyFile, []byte("k"), 0600); err != nil {
		t.Fatal(err)
	}
	s, mux := start(hostPortOf(t, srv.URL))
	call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "unused", URL: srv.URL + "/v1", Key: "k", Password: "owner-pass",
	}, 200)
	call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "local", URL: srv.URL + "/v1", Key: "k", Password: "owner-pass",
	}, 200)
	providers := s.Config().Providers
	local := qualifyModel(providers[len(providers)-1].ID, "m")
	choices := ModelSettings{
		Model: "env_main::m", Models: map[string][]string{"env_main::m": {}, "env_work::m": {}, "m": {}, local: {}},
		ImageModels: []string{}, WordsModel: local,
	}
	call(t, mux, "PUT", "/api/ai/models", choices, 200)

	// The key file and LOCAL_HOSTS are gone, and only one provider is left.
	if err := os.Remove(keyFile); err != nil {
		t.Fatal(err)
	}
	s, mux = start()
	all := func(when string) {
		t.Helper()
		if cfg := s.Config(); len(cfg.Models) != 4 || cfg.WordsModel != local {
			t.Fatalf("%s: lost models: %+v", when, cfg.ModelSettings)
		}
	}
	all("started without the keys")
	var catalog ModelCatalog
	if err := json.Unmarshal(call(t, mux, "GET", "/api/ai/models", nil, 200), &catalog); err != nil {
		t.Fatal(err)
	}
	var off []string
	for _, p := range catalog.Problems {
		off = append(off, p.Name)
		if p.Error == "" {
			t.Errorf("%s doesn't say why it is off", p.Name)
		}
	}
	if len(catalog.Models) != 1 || len(off) != 3 || slices.Contains(off, "unused") {
		t.Errorf("models %+v, problems %q", catalog.Models, off)
	}
	call(t, mux, "PUT", "/api/ai/models", choices, 200)
	all("saved again")
	// But no other model of them can be turned on.
	choices.Models = map[string][]string{"env_main::m": {}, "env_work::other": {}}
	choices.WordsModel = ""
	call(t, mux, "PUT", "/api/ai/models", choices, 400)
	all("refused")

	if err := os.WriteFile(keyFile, []byte("k"), 0600); err != nil {
		t.Fatal(err)
	}
	s, _ = start(hostPortOf(t, srv.URL))
	all("started with the keys")
}

func TestReloadConnectionsClearsCachesAndIgnoresInactiveLegacyName(t *testing.T) {
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	// Legacy AI_BASE_URL set without key (legacyReady=false).
	s, err := New(Settings{
		BaseURL:   "https://openrouter.ai/api/v1",
		Secrets:   secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:  32,
		MaxOutput: 64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	s.OnCheckPassword(mockPassword("owner-pass"))
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)

	s.mu.Lock()
	s.asked = time.Now()
	s.abouts = map[string]mcpclient.About{"old": {}}
	s.greeted = time.Now()
	s.mu.Unlock()

	raw := call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "openrouter", URL: "https://openrouter.ai/api/v1", Key: "key-or", Password: "owner-pass",
	}, 200)
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.Providers) != 1 || cfg.Providers[0].Status != ConnectionStatusActive {
		t.Fatalf("expected Settings provider named openrouter to be active, got %+v", cfg.Providers)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.asked.IsZero() || s.abouts != nil || !s.greeted.IsZero() {
		t.Fatalf("expected caches cleared on reloadConnections: asked=%v abouts=%v greeted=%v", s.asked, s.abouts, s.greeted)
	}
}

func TestConnectionUpdateGuardsAndCanManage(t *testing.T) {
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	// canManage=false rejects addServer/updateServer.
	sOff, err := New(Settings{Secrets: secrets.Config{StateDir: filepath.Join(dir, "state")}}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer sOff.Close()
	muxOff := http.NewServeMux()
	sOff.Register(muxOff)
	call(t, muxOff, "POST", "/api/ai/servers", MCPServerInput{Name: "srv", URL: "https://mcp.example.com/mcp"}, 503)
	call(t, muxOff, "PUT", "/api/ai/servers/m_missing", MCPServerInput{Name: "srv", URL: "https://mcp.example.com/mcp"}, 503)

	// Deleting a row while PUT waits on password check returns 404, not 200.
	s, err := New(Settings{
		Secrets:   secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:  32,
		MaxOutput: 64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)
	s.OnCheckPassword(mockPassword("owner-pass"))

	raw := call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "prov", URL: "https://one.example.com/v1", Key: "k1", Password: "owner-pass",
	}, 200)
	var cfg Config
	_ = json.Unmarshal(raw, &cfg)
	pid := cfg.Providers[0].ID
	s.OnCheckPassword(func(string) (int, string) {
		_, _ = s.db.Exec(`DELETE FROM ai_providers WHERE id=?`, pid)
		return http.StatusOK, ""
	})
	call(t, mux, "PUT", "/api/ai/providers/"+pid, ProviderInput{
		Name: "prov", URL: "https://two.example.com/v1", Key: "k2", Password: "owner-pass",
	}, 404)

	s.OnCheckPassword(mockPassword("owner-pass"))
	raw = call(t, mux, "POST", "/api/ai/servers", MCPServerInput{
		Name: "mcp", URL: "https://mcp1.example.invalid/mcp", Password: "owner-pass",
	}, 200)
	_ = json.Unmarshal(raw, &cfg)
	mid := cfg.AllServers[0].ID
	s.OnCheckPassword(func(string) (int, string) {
		_, _ = s.db.Exec(`UPDATE ai_mcp_servers SET header='X-Changed' WHERE id=?`, mid)
		return http.StatusOK, ""
	})
	call(t, mux, "PUT", "/api/ai/servers/"+mid, MCPServerInput{
		Name: "mcp", URL: "https://mcp2.example.invalid/mcp", Password: "owner-pass",
	}, 409)
}

func TestSplitModelLegacyAndSearchProviderPreference(t *testing.T) {
	if pid, raw := splitModel("vendor::model"); pid != "" || raw != "vendor::model" {
		t.Fatalf("legacy model with :: must not split, got pid=%q raw=%q", pid, raw)
	}
	if pid, raw := splitModel("p_abc::vendor/model"); pid != "p_abc" || raw != "vendor/model" {
		t.Fatalf("expected p_abc split, got pid=%q raw=%q", pid, raw)
	}
	if pid, raw := splitModel("env_or::vendor/model"); pid != "env_or" || raw != "vendor/model" {
		t.Fatalf("expected env_or split, got pid=%q raw=%q", pid, raw)
	}

	s := &Service{
		config: Config{
			Providers: []ProviderInfo{
				{ID: "p_1", Status: ConnectionStatusActive},
				{ID: "p_2", Status: ConnectionStatusActive},
			},
			ModelSettings: ModelSettings{
				Models: map[string][]string{"p_1::m1": {}, "p_2::m2": {}},
			},
		},
		providers: map[string]*activeProvider{
			"p_1": {info: ProviderInfo{ID: "p_1", Status: ConnectionStatusActive}, client: &bifrostProvider{router: true}},
			"p_2": {info: ProviderInfo{ID: "p_2", Status: ConnectionStatusActive}, client: &bifrostProvider{router: true}},
		},
	}
	pid, _, model, ok := s.searchProvider(s.config, "p_2::m2")
	if !ok || pid != "p_2" || model != "p_2::m2" {
		t.Fatalf("expected preferred provider p_2 chosen, got ok=%v pid=%q model=%q", ok, pid, model)
	}
}

func TestTestProviderAndMCPServer(t *testing.T) {
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	const apiKey = "super-secret-api-key"
	const mcpToken = "super-secret-mcp-token"

	modelSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+apiKey {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"m1"},{"id":"m2"}]}`)
	}))
	defer modelSrv.Close()
	modelHost := strings.TrimPrefix(modelSrv.URL, "http://")

	mcpApp := mcp.NewServer(&mcp.Implementation{Name: "demo", Version: "1"}, nil)
	mcpApp.AddTool(&mcp.Tool{Name: "ping", InputSchema: map[string]any{"type": "object"}},
		func(_ context.Context, _ *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: "pong"}}}, nil
		})
	mcpHandler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return mcpApp }, nil)
	mcpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+mcpToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		mcpHandler.ServeHTTP(w, r)
	}))
	defer mcpSrv.Close()
	mcpHost := strings.TrimPrefix(mcpSrv.URL, "http://")

	s, err := New(Settings{
		Providers:  []ProviderConfig{{Name: "envp", URL: modelSrv.URL + "/v1", Key: apiKey}},
		Servers:    []mcpclient.Server{{Name: "envm", URL: mcpSrv.URL, Token: mcpToken}},
		LocalHosts: []string{modelHost, mcpHost},
		Secrets:    secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:   32,
		MaxOutput:  64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.OnCheckPassword(mockPassword("owner-pass"))
	mux := http.NewServeMux()
	s.Register(mux)

	decode := func(raw []byte) ConnectionTestResult {
		t.Helper()
		var out ConnectionTestResult
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	// Test env provider.
	raw := call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{ID: "env_envp"}, 200)
	if res := decode(raw); !res.OK || res.Count != 2 {
		t.Fatalf("expected env provider ok with 2 models, got %+v", res)
	}
	// Unknown provider returns 404.
	call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{ID: "p_missing"}, 404)
	// Draft provider requires password and rejects un-allowlisted local URLs.
	call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{URL: modelSrv.URL + "/v1", Key: apiKey}, 401)
	call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{URL: "http://127.0.0.1:1/v1", Key: apiKey, Password: "owner-pass"}, 400)
	// Draft provider with bad key returns ok=false without leaking the key.
	raw = call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{URL: modelSrv.URL + "/v1", Key: "bad-key-value", Password: "owner-pass"}, 200)
	if res := decode(raw); res.OK || strings.Contains(res.Error, "bad-key-value") {
		t.Fatalf("expected failure without leaking key, got %+v", res)
	}
	// Save a provider and test by ID; URL change requires password & new key.
	raw = call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "saved", URL: modelSrv.URL + "/v1", Key: apiKey, Password: "owner-pass",
	}, 200)
	var cfg Config
	_ = json.Unmarshal(raw, &cfg)
	var pid string
	for _, p := range cfg.Providers {
		if p.Name == "saved" {
			pid = p.ID
		}
	}
	raw = call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{ID: pid}, 200)
	if res := decode(raw); !res.OK || res.Count != 2 {
		t.Fatalf("expected saved provider ok, got %+v", res)
	}
	call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{ID: pid, URL: "https://other.example/v1"}, 400)
	call(t, mux, "POST", "/api/ai/providers/test", ProviderTestInput{ID: pid, URL: "https://other.example/v1", Key: "k"}, 401)

	// Test env MCP server.
	raw = call(t, mux, "POST", "/api/ai/servers/test", MCPServerTestInput{ID: "env_envm", Name: "envm"}, 200)
	if res := decode(raw); !res.OK || res.Count != 1 || len(res.Tools) != 1 || res.Tools[0].Name != "ping" {
		t.Fatalf("expected env MCP server ok with 1 tool (ping), got %+v", res)
	}
	// Testing an existing server updates the cached tools returned in Config().
	if idx := slices.IndexFunc(s.Config().AllServers, func(srv ServerInfo) bool { return srv.Name == "envm" }); idx < 0 || len(s.Config().AllServers[idx].Tools) != 1 || s.Config().AllServers[idx].Tools[0].Name != "ping" {
		t.Fatalf("expected env MCP server tools cached in Config(), got %+v", s.Config().AllServers)
	}
	// Draft MCP server requires password and returns tools without polluting saved servers.
	call(t, mux, "POST", "/api/ai/servers/test", MCPServerTestInput{Name: "draft", URL: mcpSrv.URL, Token: mcpToken}, 401)
	raw = call(t, mux, "POST", "/api/ai/servers/test", MCPServerTestInput{Name: "draft", URL: mcpSrv.URL, Token: mcpToken, Password: "owner-pass"}, 200)
	if res := decode(raw); !res.OK || res.Count != 1 || len(res.Tools) != 1 || res.Tools[0].Name != "ping" {
		t.Fatalf("expected draft MCP server ok with 1 tool (ping), got %+v", res)
	}
	// Save MCP server and verify URL change does not reuse stored token.
	raw = call(t, mux, "POST", "/api/ai/servers", MCPServerInput{
		Name: "savedm", URL: mcpSrv.URL, Token: mcpToken, Password: "owner-pass",
	}, 200)
	_ = json.Unmarshal(raw, &cfg)
	var mid string
	for _, srv := range cfg.AllServers {
		if srv.Name == "savedm" {
			mid = srv.ID
		}
	}
	raw = call(t, mux, "POST", "/api/ai/servers/test", MCPServerTestInput{ID: mid}, 200)
	if res := decode(raw); !res.OK || res.Count != 1 || len(res.Tools) != 1 || res.Tools[0].Name != "ping" {
		t.Fatalf("expected saved MCP server ok with 1 tool (ping), got %+v", res)
	}
	if idx := slices.IndexFunc(s.Config().AllServers, func(srv ServerInfo) bool { return srv.ID == mid }); idx < 0 || len(s.Config().AllServers[idx].Tools) != 1 || s.Config().AllServers[idx].Tools[0].Name != "ping" {
		t.Fatalf("expected saved MCP server tools cached in Config(), got %+v", s.Config().AllServers)
	}
	call(t, mux, "POST", "/api/ai/servers/test", MCPServerTestInput{ID: mid, URL: mcpSrv.URL + "/other"}, 401)
	// With password and no token, URL change must send no stored token and therefore fail auth.
	raw = call(t, mux, "POST", "/api/ai/servers/test", MCPServerTestInput{ID: mid, URL: mcpSrv.URL + "/other", Password: "owner-pass"}, 200)
	if res := decode(raw); res.OK || strings.Contains(res.Error, mcpToken) {
		t.Fatalf("expected changed-URL MCP test to fail without reusing token, got %+v", res)
	}
}

func TestProviderAndModelUpdatesPreserveFailedChatRuns(t *testing.T) {
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	s, err := New(Settings{
		Secrets:   secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:  32,
		MaxOutput: 64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	s.OnCheckPassword(mockPassword("owner-pass"))
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)

	raw := call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "prov", URL: "https://one.example.com/v1", Key: "bad-key", Password: "owner-pass",
	}, 200)
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	pid := cfg.Providers[0].ID

	seed := func(id string, req RunRequest) {
		t.Helper()
		req.ID = id
		body, err := json.Marshal(req)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.db.Exec(`INSERT INTO ai_runs(request_id,request,started,error) VALUES (?,?,?,?)`,
			id, string(body), time.Now().UnixMilli(), "AI endpoint returned HTTP 400. Check the model and credentials."); err != nil {
			t.Fatal(err)
		}
	}
	seed("empty-chat", RunRequest{ConversationID: "c1", Prompt: "Don't lose my prompt"})
	seed("stepped-chat", RunRequest{ConversationID: "c2", Prompt: "Research"})
	if _, err := s.db.Exec(`INSERT INTO ai_steps(request_id,number,step) VALUES ('stepped-chat',1,'{}')`); err != nil {
		t.Fatal(err)
	}
	seed("failed-thread", RunRequest{DocumentID: "doc1", ThreadID: "t1", Prompt: "Check this"})

	call(t, mux, "PUT", "/api/ai/providers/"+pid, ProviderInput{
		Name: "prov", URL: "https://one.example.com/v1", Key: "good-key",
	}, 200)

	runs, err := s.unfinished(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, r := range runs {
		ids = append(ids, r.ID)
	}
	if !slices.Contains(ids, "empty-chat") || !slices.Contains(ids, "stepped-chat") || !slices.Contains(ids, "failed-thread") {
		t.Fatalf("expected all failed runs (including 0-step chat) to be preserved, got %v", ids)
	}
}

func TestUpgradePreservesLegacyBaseURLModelChoices(t *testing.T) {
	cases := []struct {
		name    string
		baseURL string
		model   string
	}{
		{name: "anthropic /v1", baseURL: "https://api.anthropic.com/v1", model: "claude-sonnet-4-6"},
		{name: "gemini /v1beta/openai", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Run("ai_model_settings legacy row", func(t *testing.T) {
				dir := t.TempDir()
				store, err := vault.Open(dir)
				if err != nil {
					t.Fatal(err)
				}
				defer store.Close()

				// Create schema by opening once, then seed pre-upgrade ai_model_settings keyed by raw BaseURL.
				initSvc, err := New(Settings{BaseURL: tc.baseURL, Key: "k", MaxCalls: 32, MaxOutput: 64 << 10}, store)
				if err != nil {
					t.Fatal(err)
				}
				initSvc.Close()

				saved := ModelSettings{Model: tc.model, Models: map[string][]string{tc.model: {}}, ImageModels: []string{}}
				raw, err := json.Marshal(saved)
				if err != nil {
					t.Fatal(err)
				}
				rawKey := sha256.Sum256([]byte(tc.baseURL))
				if _, err := store.DB().Exec(`DELETE FROM ai_workspace_models; INSERT OR REPLACE INTO ai_model_settings(provider, settings) VALUES (?, ?)`, rawKey[:], raw); err != nil {
					t.Fatal(err)
				}

				svc, err := New(Settings{BaseURL: tc.baseURL, Key: "k", MaxCalls: 32, MaxOutput: 64 << 10}, store)
				if err != nil {
					t.Fatal(err)
				}
				defer svc.Close()
				if got := svc.Config().Model; got != tc.model {
					t.Fatalf("lost legacy ai_model_settings model choice: got %q, want %q", got, tc.model)
				}
			})

			t.Run("ai_workspace_models pre-upgrade and normalized endpoint hashes", func(t *testing.T) {
				for _, hashURL := range []string{tc.baseURL, func() string { _, norm := resolveProtocol(ProviderProtocolAuto, tc.baseURL); return norm }()} {
					dir := t.TempDir()
					store, err := vault.Open(dir)
					if err != nil {
						t.Fatal(err)
					}
					defer store.Close()

					initSvc, err := New(Settings{BaseURL: tc.baseURL, Key: "k", MaxCalls: 32, MaxOutput: 64 << 10}, store)
					if err != nil {
						t.Fatal(err)
					}
					initSvc.Close()

					saved := ModelSettings{Model: tc.model, Models: map[string][]string{tc.model: {}}, ImageModels: []string{}}
					raw, _ := json.Marshal(saved)
					eps, _ := json.Marshal(map[string]string{"": endpointHash(hashURL)})
					if _, err := store.DB().Exec(`INSERT OR REPLACE INTO ai_workspace_models(singleton, settings, endpoints) VALUES (1, ?, ?)`, raw, eps); err != nil {
						t.Fatal(err)
					}

					svc, err := New(Settings{BaseURL: tc.baseURL, Key: "k", MaxCalls: 32, MaxOutput: 64 << 10}, store)
					if err != nil {
						t.Fatal(err)
					}
					defer svc.Close()
					if got := svc.Config().Model; got != tc.model {
						t.Fatalf("lost workspace model choice for hashURL=%q: got %q, want %q", hashURL, got, tc.model)
					}
				}
			})
		})
	}

	// Legacy Gemini models saved with a "models/" prefix are normalized on load.
	t.Run("gemini models/ prefix normalized on load", func(t *testing.T) {
		dir := t.TempDir()
		store, err := vault.Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		defer store.Close()

		const gemURL = "https://generativelanguage.googleapis.com/v1beta/openai"
		initSvc, err := New(Settings{BaseURL: gemURL, Key: "k", MaxCalls: 32, MaxOutput: 64 << 10}, store)
		if err != nil {
			t.Fatal(err)
		}
		initSvc.Close()

		saved := ModelSettings{
			Model:       "models/gemini-2.5-flash",
			Models:      map[string][]string{"models/gemini-2.5-flash": {"low"}},
			ImageModels: []string{"models/gemini-2.5-flash-image"},
			ImageModel:  "models/gemini-2.5-flash-image",
			VoiceModel:  "models/gemini-2.5-flash",
		}
		raw, _ := json.Marshal(saved)
		eps, _ := json.Marshal(map[string]string{"": endpointHash(gemURL)})
		if _, err := store.DB().Exec(`INSERT OR REPLACE INTO ai_workspace_models(singleton, settings, endpoints) VALUES (1, ?, ?)`, raw, eps); err != nil {
			t.Fatal(err)
		}

		svc, err := New(Settings{BaseURL: gemURL, Key: "k", MaxCalls: 32, MaxOutput: 64 << 10}, store)
		if err != nil {
			t.Fatal(err)
		}
		defer svc.Close()
		cfg := svc.Config()
		if cfg.Model != "gemini-2.5-flash" || cfg.ImageModel != "gemini-2.5-flash-image" || cfg.VoiceModel != "gemini-2.5-flash" || cfg.Models["gemini-2.5-flash"] == nil {
			t.Fatalf("expected models/ prefix stripped on load, got %+v", cfg.ModelSettings)
		}
	})
}

func TestContinueFallsBackWhenOriginalModelRemoved(t *testing.T) {
	modelSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"m1"}]}`))
		case "/v1/chat/completions":
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"Recovered.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer modelSrv.Close()

	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	u, _ := url.Parse(modelSrv.URL)
	s, err := New(Settings{
		LocalHosts: []string{u.Host},
		Secrets:    secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:   32,
		MaxOutput:  64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	s.OnCheckPassword(mockPassword("owner-pass"))
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)

	raw := call(t, mux, "POST", "/api/ai/providers", ProviderInput{
		Name: "local", URL: modelSrv.URL + "/v1", Key: "k1", Password: "owner-pass",
	}, 200)
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	modelID := qualifyModel(cfg.Providers[0].ID, "m1")
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model:       modelID,
		Models:      map[string][]string{modelID: {}},
		ImageModels: []string{},
	}, 200)

	q := RunRequest{
		ID:              "stale-model-run",
		ConversationID:  "chat-stale",
		Prompt:          "Hello",
		Model:           "p_removed::old-model",
		ReasoningEffort: "high",
	}
	body, err := json.Marshal(q)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`INSERT INTO ai_runs(request_id,request,started,error) VALUES (?,?,?,?)`,
		q.ID, string(body), time.Now().UnixMilli(), "AI endpoint returned HTTP 400. Check the model and credentials."); err != nil {
		t.Fatal(err)
	}
	call(t, mux, "POST", "/api/ai/runs/"+q.ID+"/continue", nil, 200)

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		runs, err := s.unfinished(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if len(runs) == 0 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("expected continued run with fallback model to finish")
}
