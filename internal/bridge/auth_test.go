package bridge

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/modelcontextprotocol/go-sdk/oauthex"
	"golang.org/x/oauth2"
)

func TestPublicEndpointDisabled(t *testing.T) {
	t.Setenv("MCP_GRANTS", "")
	h, err := New(t.Context(), nil, "https://notes.example", 64<<20, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/mcp", metadataPath} {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusNotFound {
			t.Errorf("unexpected public endpoint %s: %d", path, w.Code)
		}
	}
}

func TestInvalidGrantsFailClosed(t *testing.T) {
	for _, raw := range []string{
		`[{"subject":"A","scopes":["read"],"folders":["Safe"]}]`,
		`[{"subject":"A","scopes":["read"],"folder":"Safe/../Secrets"}]`,
		`[{"subject":"A","scopes":["read"]},{"subject":"A","scopes":["write"]}]`,
		`[{"subject":"A","scopes":["all"]}]`,
		`[{"subject":"A","scopes":["purge"],"folder":"Shared"}]`,
		`[{"subject":"A","scopes":["git"],"folder":"Shared"}]`,
		`[{"tokenSha256":"weak","scopes":["write"]}]`,
		`[{"subject":"A","scopes":["read"],"remote":true}]`,
	} {
		if _, _, _, err := parseGrants(raw); err == nil {
			t.Errorf("accepted ambiguous or unsafe grant: %s", raw)
		}
	}
}

func TestOIDCIntrospectionAndRevocation(t *testing.T) {
	const origin = "https://notes.example"
	const resource = origin + "/mcp"
	var revoked atomic.Bool
	issuer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		base := "https://" + r.Host
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/.well-known/openid-configuration" {
			json.NewEncoder(w).Encode(map[string]string{"issuer": base, "introspection_endpoint": base + "/check"})
			return
		}
		id, secret, ok := r.BasicAuth()
		if r.URL.Path != "/check" || r.Method != "POST" || !ok || id != "resource" || secret != "secret" || r.PostFormValue("token_type_hint") != "access_token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		claims := map[string]any{
			"active": !revoked.Load(), "token_type": "Bearer", "iss": base, "sub": "owner", "aud": resource,
			"exp": time.Now().Add(time.Hour).Unix(), "scope": "read write",
		}
		switch r.PostFormValue("token") {
		case "exp":
			claims["exp"] = 1
		case "other":
			claims["sub"] = "stranger"
		case "iss":
			claims["iss"] = "https://other.example"
		case "none":
			claims["scope"] = "write"
		case "wrong":
			claims["aud"] = resource + "-other"
		case "refresh":
			claims["token_type"] = "refresh_token"
		case "multiple":
			claims["aud"] = []string{"other", resource}
		}
		json.NewEncoder(w).Encode(claims)
	}))
	defer issuer.Close()
	t.Setenv("MCP_ISSUER", issuer.URL)
	t.Setenv("MCP_CLIENT_ID", "resource")
	t.Setenv("MCP_CLIENT_SECRET", "secret")
	tools := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		info := auth.TokenInfoFromContext(r.Context())
		if info == nil || !slices.Equal(info.Scopes, []string{"read"}) || info.Extra["folder"] != "Shared" {
			t.Error("token did not intersect with server grant")
		}
		w.WriteHeader(http.StatusNoContent)
	})
	h, err := remoteHandler(t.Context(), tools, origin, map[string]grant{"owner": {Folder: "Shared", Scopes: []string{"read", "comment"}}}, nil, issuer.Client())
	if err != nil {
		t.Fatal(err)
	}
	request := func(path, token, from string, code int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, origin+path, nil)
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		if from != "" {
			r.Header.Set("Origin", from)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s (%s): got %d want %d", path, token, w.Code, code)
		}
		return w
	}
	w := request("/mcp", "", "", 401)
	if !strings.Contains(w.Header().Get("WWW-Authenticate"), `resource_metadata="`+origin+metadataPath+`"`) {
		t.Error("missing discovery challenge")
	}
	var meta oauthex.ProtectedResourceMetadata
	if json.Unmarshal(request(metadataPath, "", "", 200).Body.Bytes(), &meta) != nil || meta.Resource != resource || !slices.Equal(meta.AuthorizationServers, []string{issuer.URL}) {
		t.Fatal("wrong resource discovery")
	}
	for _, token := range []string{"exp", "other", "iss", "none", "wrong", "refresh"} {
		request("/mcp", token, "", 401)
	}
	request("/mcp", "valid", "https://evil.example", 403)
	request("/mcp", "multiple", origin, 204)
	request("/mcp", "valid", "", 204)

	t.Run("remote file tools", func(t *testing.T) {
		store, entries := localWorkspace(t)
		handler, err := remoteHandler(t.Context(), streamable(newServer(store, 64<<20, nil)), origin, map[string]grant{"owner": {Folder: "Shared", Scopes: []string{"read", "write"}}}, nil, issuer.Client())
		if err != nil {
			t.Fatal(err)
		}
		remote := httptest.NewTLSServer(handler)
		defer remote.Close()
		httpClient := remote.Client()
		httpClient.Transport = &oauth2.Transport{Base: httpClient.Transport, Source: oauth2.StaticTokenSource(&oauth2.Token{AccessToken: "valid"})}
		c, err := mcp.NewClient(implementation, nil).Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: remote.URL + "/mcp", HTTPClient: httpClient, DisableStandaloneSSE: true}, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		for tool, err := range c.Tools(t.Context(), nil) {
			if err != nil {
				t.Fatal(err)
			}
			if tool.Name == "import_asset" {
				t.Fatal("local importer exposed over HTTP")
			}
		}
		file := call(t, c, "upload_asset", map[string]any{"path": "Shared/manual.zip", "dataBase64": "UEsDBA==", "expectedRevision": 0, "idempotencyKey": "archive"}, "")
		note := entries["Shared/note.md"]
		call(t, c, "attach_file", map[string]any{"id": note.ID, "fileId": file["id"], "expectedRevision": note.Revision, "idempotencyKey": "link"}, "")
		if text := call(t, c, "read", noteArgs{note.ID}, "")["text"].(string); !strings.Contains(text, "[manual.zip](manual.zip)") {
			t.Fatal(text)
		}
		call(t, c, "lookup", pathArgs{"Shared2/hidden.md"}, "not_found")
		call(t, c, "git_status", struct{}{}, "insufficient_scope")
	})
	revoked.Store(true)
	request("/mcp", "valid", "", 401)
}

func TestRemoteStaticToken(t *testing.T) {
	const origin = "https://notes.example"
	secret := strings.Repeat("ab", 32)
	raw := `[{"tokenSha256":"` + digest(secret) + `","scopes":["read","write","comment","purge","git"],"remote":true},` +
		`{"tokenSha256":"` + digest("socket-only") + `","scopes":["read"]}]`
	local, subjects, tokens, err := parseGrants(raw)
	if err != nil || len(local) != 2 || len(subjects) != 0 || len(tokens) != 1 {
		t.Fatalf("parse: %v local=%d subjects=%d tokens=%d", err, len(local), len(subjects), len(tokens))
	}
	if _, err := remoteHandler(t.Context(), http.NotFoundHandler(), "http://notes.example", nil, tokens, nil); err == nil {
		t.Fatal("accepted a static token over plain HTTP")
	}

	store, entries := localWorkspace(t)
	handler, err := remoteHandler(t.Context(), streamable(newServer(store, 64<<20, nil)), origin, nil, tokens, nil)
	if err != nil {
		t.Fatal(err)
	}
	status := func(path, token string) int {
		r := httptest.NewRequest(http.MethodPost, origin+path, strings.NewReader(`{}`))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w.Code
	}
	for _, token := range []string{"", "wrong", "socket-only", digest(secret)} {
		if code := status("/mcp", token); code != http.StatusUnauthorized {
			t.Errorf("token %q: got %d want 401", token, code)
		}
	}
	if code := status(metadataPath, ""); code != http.StatusNotFound {
		t.Errorf("OAuth metadata served without an issuer: %d", code)
	}

	// Raw JSON-RPC like curl: resource results must carry a valid cacheScope.
	for _, body := range []string{
		`{"jsonrpc":"2.0","id":1,"method":"resources/list"}`,
		`{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"` + resourceURI("Shared/note.md") + `"}}`,
	} {
		r := httptest.NewRequest(http.MethodPost, origin+"/mcp", strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+secret)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Accept", "application/json, text/event-stream")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		var reply struct {
			Result struct {
				CacheScope string `json:"cacheScope"`
			} `json:"result"`
		}
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &reply) != nil || reply.Result.CacheScope != "private" {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body)
		}
	}

	remote := httptest.NewTLSServer(handler)
	defer remote.Close()
	httpClient := remote.Client()
	httpClient.Transport = &oauth2.Transport{Base: httpClient.Transport, Source: oauth2.StaticTokenSource(&oauth2.Token{AccessToken: secret})}
	c, err := mcp.NewClient(implementation, nil).Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: remote.URL + "/mcp", HTTPClient: httpClient, DisableStandaloneSSE: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	// No folder restriction: notes in every folder are visible and writable.
	for _, path := range []string{"Shared/note.md", "Shared2/hidden.md"} {
		call(t, c, "read", noteArgs{entries[path].ID}, "")
	}
	call(t, c, "create_note", map[string]any{"path": "Shared2/new.md", "text": "hi", "expectedRevision": 0, "idempotencyKey": "new"}, "")
}

// A reverse proxy on the same machine connects over loopback and passes the
// public host name on.
func TestRemoteEndpointBehindALocalProxy(t *testing.T) {
	const origin = "https://notes.example"
	_, _, tokens, err := parseGrants(`[{"tokenSha256":"` + digest("secret") + `","scopes":["read"],"remote":true}]`)
	if err != nil {
		t.Fatal(err)
	}
	store, _ := localWorkspace(t)
	handler, err := remoteHandler(t.Context(), streamable(newServer(store, 64<<20, nil)), origin, nil, tokens, nil)
	if err != nil {
		t.Fatal(err)
	}
	loopback := httptest.NewServer(handler)
	defer loopback.Close()
	for _, tc := range []struct {
		name, token, from string
		want              int
	}{
		{"with a token", "secret", "", http.StatusOK},
		{"from the app's own origin", "secret", origin, http.StatusOK},
		// A page that points its own name at this machine has neither.
		{"without a token", "", "", http.StatusUnauthorized},
		{"from another origin", "secret", "http://notes.example", http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, err := http.NewRequestWithContext(t.Context(), http.MethodPost, loopback.URL+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
			if err != nil {
				t.Fatal(err)
			}
			r.Host = "notes.example"
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Accept", "application/json, text/event-stream")
			if tc.token != "" {
				r.Header.Set("Authorization", "Bearer "+tc.token)
			}
			if tc.from != "" {
				r.Header.Set("Origin", tc.from)
			}
			res, err := loopback.Client().Do(r)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			if res.StatusCode != tc.want {
				body, _ := io.ReadAll(res.Body)
				t.Fatalf("got %d %s, want %d", res.StatusCode, body, tc.want)
			}
		})
	}
}
