// Package bridge exposes the vault as scoped MCP tools. Only the workspace
// process opens the vault; the stdio command is an authenticated client.
//
//   - bridge.go starts the endpoints that Config asks for
//   - grants.go says who may do what, public.go serves them over HTTPS,
//     local.go over a private socket, and stdio.go is the client of that socket
//   - tools.go lists every tool. Most of them come from internal/tools, which
//     the assistant in the app has too: add new ones there
//   - access.go is the vault as one grant may see it, change.go saves changes,
//     and answer.go is what goes back to the agent
//   - resources.go and prompts.go offer files as mentions and skills as
//     commands, in clients that have such lists
//   - uploads.go, import.go and whole.go are the tools that only agents have
package bridge

import (
	"context"
	"net/http"
	"time"

	"folio/internal/backup"
	"folio/internal/sheet"
	"folio/internal/tools"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Config is how the owner set up MCP. docs/agents/connect.md describes each setting.
type Config struct {
	// Grants is a JSON array. Without it there is no MCP at all.
	Grants string
	// Issuer verifies the access tokens of grants for an OAuth subject. The
	// client ID and secret identify this server to it.
	Issuer, ClientID, ClientSecret string
	// Socket is where clients on this machine connect.
	Socket string
	// Origin is the app's own origin. The public endpoint is at its /mcp.
	Origin string
	// UploadLimit is the largest attachment in bytes.
	UploadLimit int64
	// Attachments is the folder for new ones and canvases, or empty for one beside
	// each note.
	Attachments string
	// Web is the one of the assistant.
	Web tools.WebConfig
	// WebAccess optionally supplies a shared runtime-configurable WebAccess (without
	// assistant-only provider search).
	WebAccess *tools.WebAccess
	// Sheets calculates spreadsheets.
	Sheets *sheet.Engine
	// Screens are the browsers that can draw canvases.
	Screens *tools.Screens
	// AILogs reads full AI provider HTTP call logs when enabled by the owner.
	AILogs AILogs
}

// New returns the public endpoint, which answers 404 unless a grant asks for
// it, and serves the private socket until ctx ends if a grant has a token.
func New(ctx context.Context, cfg Config, s *vault.Store, git *backup.Worker) (http.Handler, error) {
	if cfg.Grants == "" {
		return http.NotFoundHandler(), nil
	}
	g, err := parseGrants(cfg.Grants)
	if err != nil {
		return nil, err
	}
	handler := streamable(newServer(s, cfg, git))
	public := http.NotFoundHandler()
	if len(g.subjects) > 0 || len(g.remote) > 0 {
		client := &http.Client{Timeout: 8 * time.Second, CheckRedirect: noRedirect}
		public, err = publicEndpoint(ctx, cfg, g, handler, client)
		if err != nil {
			return nil, err
		}
	}
	if len(g.local) > 0 {
		// Static tokens carry no expiry.
		secured := auth.RequireBearerToken(verifyHash(g.local), &auth.RequireBearerTokenOptions{AllowMissingExpiration: true})
		if err := serveLocal(ctx, cfg.Socket, secured(handler)); err != nil {
			return nil, err
		}
	}
	return public, nil
}

// implementation is how Folio introduces itself, as a server and as a client.
var implementation = &mcp.Implementation{Name: "folio", Version: "1.0.0"}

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

// A redirect could send the credentials somewhere else.
func noRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
