package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/go-jose/go-jose/v4/jwt"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/oauthex"
)

const metadataPath = "/.well-known/oauth-protected-resource/mcp"

// publicEndpoint serves /mcp and its discovery document. OAuth subjects are
// introspected at the issuer; remote token grants are checked against their
// configured hash.
func publicEndpoint(ctx context.Context, cfg Config, g grants, tools http.Handler, client *http.Client) (http.Handler, error) {
	if !isHTTPS(cfg.Origin) {
		return nil, errors.New("remote MCP requires an HTTPS APP_ORIGIN")
	}
	mux := http.NewServeMux()
	// Static tokens carry no expiry; introspected tokens always do.
	options := &auth.RequireBearerTokenOptions{AllowMissingExpiration: len(g.remote) > 0}
	verify := verifyHash(g.remote)
	if len(g.subjects) > 0 {
		p, err := discover(ctx, cfg, g.subjects, client)
		if err != nil {
			return nil, err
		}
		metadata := auth.ProtectedResourceMetadataHandler(&oauthex.ProtectedResourceMetadata{
			Resource: p.resource, AuthorizationServers: []string{p.issuer},
			ScopesSupported: scopes, BearerMethodsSupported: []string{"header"},
		})
		mux.Handle(metadataPath, metadata)
		mux.Handle("/.well-known/oauth-protected-resource", metadata)
		options.ResourceMetadataURL = cfg.Origin + metadataPath
		verify = firstOf(verify, p.verify)
	}
	secured := auth.RequireBearerToken(verify, options)(tools)
	mux.HandleFunc("/mcp", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if origins := r.Header.Values("Origin"); len(origins) > 1 || len(origins) == 1 && origins[0] != cfg.Origin {
			http.Error(w, "invalid origin", http.StatusForbidden)
			return
		}
		secured.ServeHTTP(w, r)
	})
	return mux, nil
}

func firstOf(verifiers ...auth.TokenVerifier) auth.TokenVerifier {
	return func(ctx context.Context, token string, r *http.Request) (*auth.TokenInfo, error) {
		for _, verify := range verifiers {
			if info, err := verify(ctx, token, r); err == nil {
				return info, nil
			}
		}
		return nil, auth.ErrInvalidToken
	}
}

func isHTTPS(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == ""
}

// provider is the OAuth issuer, asked about every access token.
type provider struct {
	client                                 *http.Client
	issuer, id, secret, endpoint, resource string
	subjects                               map[string]grant
}

// discover finds the issuer's introspection endpoint.
func discover(ctx context.Context, cfg Config, subjects map[string]grant, client *http.Client) (*provider, error) {
	if !isHTTPS(cfg.Issuer) || cfg.ClientID == "" || cfg.ClientSecret == "" {
		return nil, errors.New("remote MCP subjects require HTTPS MCP_ISSUER, MCP_CLIENT_ID and MCP_CLIENT_SECRET")
	}
	discovery, err := oidc.NewProvider(oidc.ClientContext(ctx, client), cfg.Issuer)
	if err != nil {
		return nil, errors.New("MCP OIDC issuer discovery failed")
	}
	var document struct {
		Endpoint string `json:"introspection_endpoint"`
	}
	if discovery.Claims(&document) != nil || !isHTTPS(document.Endpoint) {
		return nil, errors.New("MCP issuer must advertise an HTTPS introspection_endpoint")
	}
	return &provider{
		client: client, issuer: cfg.Issuer, id: cfg.ClientID, secret: cfg.ClientSecret,
		endpoint: document.Endpoint, resource: cfg.Origin + "/mcp", subjects: subjects,
	}, nil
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
	g, ok := p.subjects[claims.Subject]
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
