// Package bridge exposes the vault as scoped MCP tools. Only the workspace
// process opens the vault; the stdio command is an authenticated client.
package bridge

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"folio/internal/backup"
	"folio/internal/vault"
	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/go-jose/go-jose/v4/jwt"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/modelcontextprotocol/go-sdk/oauthex"
)

const metadataPath = "/.well-known/oauth-protected-resource/mcp"

var scopes = []string{"read", "comment", "write", "purge", "git"}

type grant struct {
	TokenSHA256 string   `json:"tokenSha256"`
	Subject     string   `json:"subject"`
	Scopes      []string `json:"scopes"`
	Folder      string   `json:"folder"`
	// Remote also accepts a token grant at the public HTTPS endpoint, for an
	// owner who wants a static bearer token instead of an OAuth issuer.
	Remote bool `json:"remote"`
}

func digest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// Never clean an invalid path into or out of a folder grant.
func inside(folder, p string) bool {
	return (folder == "" || p == folder || strings.HasPrefix(p, folder+"/")) && vault.ValidPath(p)
}

// parseGrants returns token grants (served on the private socket), OAuth
// subjects and the token grants also accepted at the public endpoint.
func parseGrants(raw string) (local []grant, remote map[string]grant, tokens []grant, err error) {
	var grants []grant
	invalid := errors.New("invalid MCP_GRANTS: expected unique token hashes or subjects, scopes, optional relative folder and optional remote on token grants")
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&grants) != nil || dec.Decode(new(any)) != io.EOF {
		return nil, nil, nil, invalid
	}
	remote = make(map[string]grant)
	for _, g := range grants {
		if (g.Subject == "") == (g.TokenSHA256 == "") || g.Remote && g.Subject != "" || len(g.Scopes) == 0 || (g.Folder != "" && !vault.ValidPath(g.Folder)) {
			return nil, nil, nil, invalid
		}
		for _, scope := range g.Scopes {
			if !slices.Contains(scopes, scope) || g.Folder != "" && (scope == "purge" || scope == "git") {
				return nil, nil, nil, invalid
			}
		}
		if g.Subject != "" {
			if _, exists := remote[g.Subject]; exists {
				return nil, nil, nil, invalid
			}
			remote[g.Subject] = g
			continue
		}
		hash, err := hex.DecodeString(g.TokenSHA256)
		if err != nil || len(hash) != sha256.Size {
			return nil, nil, nil, invalid
		}
		g.TokenSHA256 = strings.ToLower(g.TokenSHA256)
		for _, old := range local {
			if g.TokenSHA256 == old.TokenSHA256 {
				return nil, nil, nil, invalid
			}
		}
		local = append(local, g)
		if g.Remote {
			tokens = append(tokens, g)
		}
	}
	return local, remote, tokens, nil
}

func (g grant) info(principal string, expires time.Time) *auth.TokenInfo {
	return &auth.TokenInfo{
		UserID: digest(principal), Scopes: g.Scopes, Expiration: expires,
		Extra: map[string]any{"folder": g.Folder},
	}
}

func localVerifier(grants []grant) auth.TokenVerifier {
	return func(_ context.Context, token string, _ *http.Request) (*auth.TokenInfo, error) {
		hash := digest(token)
		for _, g := range grants {
			if subtle.ConstantTimeCompare([]byte(hash), []byte(g.TokenSHA256)) == 1 {
				return g.info("local:"+hash, time.Time{}), nil
			}
		}
		return nil, auth.ErrInvalidToken
	}
}

func noRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func https(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == ""
}

type provider struct {
	client                                 *http.Client
	issuer, id, secret, endpoint, resource string
	grants                                 map[string]grant
}

// Introspect *every* request, including calls after initialize. The issuer
// verifies access tokens and decides revocation; there is no JWT/session cache.
func (p *provider) verify(ctx context.Context, token string, _ *http.Request) (*auth.TokenInfo, error) {
	form := url.Values{"token": {token}, "token_type_hint": {"access_token"}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, auth.ErrInvalidToken
	}
	req.SetBasicAuth(url.QueryEscape(p.id), url.QueryEscape(p.secret))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, auth.ErrInvalidToken
	}
	defer resp.Body.Close()
	var claims struct {
		Active    bool         `json:"active"`
		Type      string       `json:"token_type"`
		Issuer    string       `json:"iss"`
		Subject   string       `json:"sub"`
		Audience  jwt.Audience `json:"aud"`
		Expires   int64        `json:"exp"`
		NotBefore int64        `json:"nbf"`
		Scope     string       `json:"scope"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&claims) != nil ||
		!claims.Active || !strings.EqualFold(claims.Type, "Bearer") || claims.Issuer != p.issuer ||
		!slices.Contains(claims.Audience, p.resource) || claims.NotBefore > time.Now().Unix() || claims.Expires <= time.Now().Unix() {
		return nil, auth.ErrInvalidToken
	}
	g, ok := p.grants[claims.Subject]
	if !ok {
		return nil, auth.ErrInvalidToken
	}
	permitted := g.Scopes
	g.Scopes = nil
	for scope := range strings.FieldsSeq(claims.Scope) {
		if slices.Contains(permitted, scope) {
			g.Scopes = append(g.Scopes, scope)
		}
	}
	if len(g.Scopes) == 0 {
		return nil, auth.ErrInvalidToken
	}
	return g.info(p.issuer+"\x00"+claims.Subject, time.Unix(claims.Expires, 0)), nil
}

// remoteHandler serves the public endpoint. OAuth subjects are introspected at
// the issuer; remote token grants are checked against their configured hash.
func remoteHandler(ctx context.Context, tools http.Handler, origin string, subjects map[string]grant, tokens []grant, client *http.Client) (http.Handler, error) {
	if !https(origin) {
		return nil, errors.New("remote MCP requires an HTTPS APP_ORIGIN")
	}
	mux := http.NewServeMux()
	var p *provider
	if len(subjects) > 0 {
		p = &provider{
			client: client,
			issuer: os.Getenv("MCP_ISSUER"), id: os.Getenv("MCP_CLIENT_ID"), secret: os.Getenv("MCP_CLIENT_SECRET"),
			resource: origin + "/mcp", grants: subjects,
		}
		if !https(p.issuer) || p.id == "" || p.secret == "" {
			return nil, errors.New("remote MCP subjects require HTTPS MCP_ISSUER, MCP_CLIENT_ID and MCP_CLIENT_SECRET")
		}
		discovery, err := oidc.NewProvider(oidc.ClientContext(ctx, p.client), p.issuer)
		if err != nil {
			return nil, errors.New("MCP OIDC issuer discovery failed")
		}
		var config struct {
			Endpoint string `json:"introspection_endpoint"`
		}
		if discovery.Claims(&config) != nil || !https(config.Endpoint) {
			return nil, errors.New("MCP issuer must advertise an HTTPS introspection_endpoint")
		}
		p.endpoint = config.Endpoint
		metadata := auth.ProtectedResourceMetadataHandler(&oauthex.ProtectedResourceMetadata{
			Resource: p.resource, AuthorizationServers: []string{p.issuer},
			ScopesSupported: scopes, BearerMethodsSupported: []string{"header"},
		})
		mux.Handle(metadataPath, metadata)
		mux.Handle("/.well-known/oauth-protected-resource", metadata)
	}
	byHash := localVerifier(tokens)
	verify := func(ctx context.Context, token string, r *http.Request) (*auth.TokenInfo, error) {
		if info, err := byHash(ctx, token, r); err == nil {
			return info, nil
		}
		if p == nil {
			return nil, auth.ErrInvalidToken
		}
		return p.verify(ctx, token, r)
	}
	// Static tokens carry no expiry; introspected tokens always do.
	options := &auth.RequireBearerTokenOptions{AllowMissingExpiration: len(tokens) > 0}
	if p != nil {
		options.ResourceMetadataURL = origin + metadataPath
	}
	secured := auth.RequireBearerToken(verify, options)(tools)
	mux.HandleFunc("/mcp", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if origins := r.Header.Values("Origin"); len(origins) > 1 || len(origins) == 1 && origins[0] != origin {
			http.Error(w, "invalid origin", http.StatusForbidden)
			return
		}
		secured.ServeHTTP(w, r)
	})
	return mux, nil
}

func streamable(server *mcp.Server) http.Handler {
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{
		Stateless: true, JSONResponse: true, MaxRequestBodyBytes: 12 << 20, PropagateRequestCancellation: true,
		// The SDK turns down a loopback request for another host name, which is
		// how a reverse proxy on the same machine connects. The check protects
		// servers without sign-in from web pages (DNS rebinding). Here every
		// request needs a bearer token, a page's Origin has to be the app's own,
		// and the local socket is out of a browser's reach.
		DisableLocalhostProtection: true,
	})
}

// New starts the private socket only for local grants. The public handler is
// disabled unless remote subjects or remote token grants are configured.
func New(ctx context.Context, s *vault.Store, origin string, uploadLimit int64, git *backup.Worker) (http.Handler, error) {
	raw := os.Getenv("MCP_GRANTS")
	if raw == "" {
		return http.NotFoundHandler(), nil
	}
	local, remote, tokens, err := parseGrants(raw)
	if err != nil {
		return nil, err
	}
	tools := streamable(newServer(s, uploadLimit, git))
	public := http.NotFoundHandler()
	if len(remote) > 0 || len(tokens) > 0 {
		client := &http.Client{Timeout: 8 * time.Second, CheckRedirect: noRedirect}
		public, err = remoteHandler(ctx, tools, strings.TrimSuffix(origin, "/"), remote, tokens, client)
		if err != nil {
			return nil, err
		}
	}
	if len(local) > 0 {
		private := auth.RequireBearerToken(localVerifier(local), &auth.RequireBearerTokenOptions{AllowMissingExpiration: true})(tools)
		if err := serveLocal(ctx, private); err != nil {
			return nil, err
		}
	}
	return public, nil
}
