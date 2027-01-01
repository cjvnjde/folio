// Package server is the browser's side of Folio: the JSON API under /api,
// sign-in, and the files of the web app.
//
//   - routes.go lists every route and the handler behind it
//   - wire.go has the JSON bodies of those routes
//   - the other files hold the handlers, grouped by what they work on
//
// Handlers only translate between HTTP and the services they are given. A
// change to the vault always goes through vault.Store.
package server

import (
	"cmp"
	"context"
	"io/fs"
	"log"
	"net/http"
	"path"
	"strings"

	"folio/internal/ai"
	"folio/internal/backup"
	"folio/internal/tools"
	"folio/internal/vault"
	"folio/internal/wire"
)

// Config is how the owner set up the app. docs/reference/settings.md describes each
// setting.
type Config struct {
	// Origin is the only origin the app is served from, without a trailing slash.
	Origin, VaultName string
	Theme, Assets     string
	VimMode           bool
	// UploadLimit is the largest attachment in bytes.
	UploadLimit int64
	// PasswordHash, or the content of PasswordHashFile, which wins, makes the
	// owner of a new vault. An existing owner keeps the password they have.
	PasswordHash, PasswordHashFile string
}

// Services is what the server puts in front of the browser. Whoever makes them
// also runs and closes them.
type Services struct {
	Vault *vault.Store
	AI    *ai.Service
	Git   *backup.Worker
	MCP   http.Handler // the public endpoint for agents
	App   fs.FS        // the built web app
	// Screens passes on what agents want to draw, or is nil without any.
	Screens *tools.Screens
}

type Server struct {
	cfg          Config
	auth         *auth
	sizes        *sizes
	state        *state
	words        words
	dictionaries dictionaries
	push         *push
	logins       throttle
	store        *vault.Store
	ai           *ai.Service
	git          *backup.Worker
	mcp          http.Handler
	screens      *tools.Screens

	open, private *http.ServeMux // the API before and after sign-in
	app           http.Handler   // the web app's files
	appPolicy     string         // their Content-Security-Policy
}

func New(cfg Config, services Services) (http.Handler, error) {
	auth, err := newAuth(services.Vault.DB(), cfg)
	if err != nil {
		return nil, err
	}
	sizes, err := newSizes(services.Vault.DB())
	if err != nil {
		return nil, err
	}
	services.Vault.OnSizes(sizes.changed.Ring)
	state, err := newState(services.Vault.DB())
	if err != nil {
		return nil, err
	}
	words, err := newWords(services.Vault.DB())
	if err != nil {
		return nil, err
	}
	dictionaries, err := newDictionaries(services.Vault.DB())
	if err != nil {
		return nil, err
	}
	push, err := newPush(services.Vault.DB(), cfg.Origin)
	if err != nil {
		return nil, err
	}
	services.AI.OnNotice(push.send)
	s := &Server{
		cfg: cfg, auth: auth, sizes: sizes, state: state, words: words, dictionaries: dictionaries, push: push, store: services.Vault, ai: services.AI, git: services.Git, mcp: services.MCP, screens: cmp.Or(services.Screens, tools.NewScreens()),
		app: appFiles{services.App}, appPolicy: appPolicy(cfg.Origin),
	}
	services.AI.OnCheckPassword(s.verifyPassword)
	s.open, s.private = s.routes()
	return s, nil
}

// ServeHTTP is the gate in front of everything the server offers: it sets
// the security headers and sends the request to the API, the MCP endpoint
// or the web app.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	// Firefox can send Origin: null for same-origin POSTs under
	// no-referrer. Keep the CSRF check strict without leaking external URLs.
	h.Set("Referrer-Policy", "same-origin")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", s.appPolicy)
	switch {
	case r.URL.Path == "/healthz":
		w.WriteHeader(http.StatusOK)
	case strings.Contains(strings.ToLower(r.URL.EscapedPath()), "%2f") || strings.ContainsAny(r.URL.Path, "\\\x00") || path.Clean(r.URL.Path) != r.URL.Path:
		wire.Fail(w, http.StatusBadRequest, "Invalid path")
	case r.URL.Path == "/mcp" || strings.HasPrefix(r.URL.Path, "/.well-known/"):
		s.mcp.ServeHTTP(w, r)
	case strings.HasPrefix(r.URL.Path, "/api/"):
		s.serveAPI(w, r)
	default:
		s.serveApp(w, r)
	}
}

// serveAPI lets a request through to its route only from the app's own
// origin and, except for signing in, only with a live session.
func (s *Server) serveAPI(w http.ResponseWriter, r *http.Request) {
	origins := r.Header.Values("Origin")
	if len(origins) > 1 || (len(origins) == 1 && origins[0] != "" && origins[0] != s.cfg.Origin) {
		wire.Fail(w, http.StatusForbidden, "Origin mismatch")
		return
	}
	// A cross-site form cannot set a custom header, and a cross-site script
	// may not send one without the server's consent.
	if r.Method != http.MethodGet && r.Method != http.MethodHead && (r.Header.Get("X-Folio") != "1" || len(origins) != 1 || origins[0] != s.cfg.Origin) {
		wire.Fail(w, http.StatusForbidden, "Missing same-origin authorization")
		return
	}
	if _, pattern := s.open.Handler(r); pattern != "" {
		s.open.ServeHTTP(w, r)
		return
	}
	device, err := s.auth.device(r)
	if err != nil {
		// After a 401, the browser would stop syncing and ask for the password.
		log.Print("session: ", err)
		wire.Fail(w, http.StatusServiceUnavailable, "Session unavailable")
		return
	}
	if device == "" {
		wire.Fail(w, http.StatusUnauthorized, "Sign in to sync")
		return
	}
	// Only the app's own requests get a packed answer. The length of one tells how much
	// its parts have in common, so nobody else may have it made: another page can send a
	// request with words to look for, but not with this header.
	if r.Header.Get("X-Folio") == "1" && accepts(r, "gzip") {
		w = wire.Packing(w)
	}
	s.private.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), deviceKey{}, device)))
}

type deviceKey struct{}

// deviceID is the signed-in browser profile that sent a request to a
// private route.
func deviceID(r *http.Request) string {
	id, _ := r.Context().Value(deviceKey{}).(string)
	return id
}

// serveApp serves the built web app. Every page of the app is the same
// document: the browser's router reads the address.
func (s *Server) serveApp(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == "/embed.html":
		// Only the isolated document may run inline scripts. Enforce an
		// opaque origin even when the bootstrap is visited directly.
		w.Header().Set("Content-Security-Policy", embedPolicy)
		w.Header().Set("Referrer-Policy", "no-referrer")
	case r.URL.Path == "/" || strings.HasPrefix(r.URL.Path, "/n/") || strings.HasPrefix(r.URL.Path, "/chat/"):
		r.URL.Path = "/"
	case strings.HasPrefix(r.URL.Path, "/assets/"):
		// Vite names these files after their content.
		w.Header().Set("Cache-Control", "public,max-age=31536000,immutable")
		if strings.HasPrefix(r.URL.Path, spellingWorker) || strings.HasPrefix(r.URL.Path, pdfWorker) {
			w.Header().Set("Content-Security-Policy", wasmPolicy)
		}
	case strings.HasSuffix(r.URL.Path, ".webmanifest"):
		// Go doesn't know the type, and nosniff keeps browsers from guessing.
		w.Header().Set("Content-Type", "application/manifest+json")
	}
	s.app.ServeHTTP(w, r)
}

// appPolicy is the Content-Security-Policy of the app's own pages.
// Video players and oEmbed addresses of other sites: see web/src/editor/media/hosted.ts.
// A spreadsheet asks the engine that calculates it for every cell while it draws, so that runs in
// the page as WebAssembly, and not in a worker. Text still can't run as a script.
func appPolicy(origin string) string {
	return `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: https: http: data:; media-src 'self' blob: https: http:; font-src 'self' data:; connect-src 'self' blob: https://www.youtube.com/oembed https://vimeo.com/api/oembed.json; manifest-src 'self'; frame-src ` + origin + `/embed.html https://www.youtube-nocookie.com/embed/ https://player.vimeo.com/video/; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`
}

// The workers that check the spelling and make a PDF run WebAssembly as well. They can load that
// and other files of Folio, and nothing else: a worker follows the policy of its own file. Vite
// names the files after web/src/spelling/spelling.worker.ts and web/src/pdf/pdfMaker.worker.ts.
const (
	spellingWorker = "/assets/spelling.worker-"
	pdfWorker      = "/assets/pdfMaker.worker-"
	wasmPolicy     = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'`
)

// embedPolicy isolates the document that runs a note's HTML blocks.
const embedPolicy = `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`
