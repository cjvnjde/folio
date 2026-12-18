package bridge

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/oauthex"
)

func TestPublicEndpointDisabled(t *testing.T) {
	t.Setenv("MCP_GRANTS", "")
	h, err := New(t.Context(), nil, "https://notes.example")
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
		`[{"tokenSha256":"weak","scopes":["write"]}]`,
	} {
		if _, _, err := parseGrants(raw); err == nil {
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
	h, err := remoteHandler(t.Context(), tools, origin, map[string]grant{"owner": {Folder: "Shared", Scopes: []string{"read", "comment"}}}, issuer.Client())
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
	revoked.Store(true)
	request("/mcp", "valid", "", 401)
}
