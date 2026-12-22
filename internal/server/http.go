package server

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"folio/internal/ai"
	"folio/internal/backup"
	"folio/internal/bridge"
	"folio/internal/vault"
)

type Config struct {
	Origin, VaultName string
	Theme, Assets     string
	VimMode           bool
	UploadLimit       int64
}
type Server struct {
	cfg   Config
	auth  *auth
	store *vault.Store
	ai    *ai.Service
	git   *backup.Worker
}

func New(ctx context.Context, cfg Config, store *vault.Store, provider *ai.Service, git *backup.Worker, web fs.FS) (http.Handler, error) {
	auth, err := newAuth(store.DB(), strings.HasPrefix(cfg.Origin, "https://"))
	if err != nil {
		return nil, err
	}
	mcp, err := bridge.New(ctx, store, cfg.Origin, cfg.UploadLimit, git)
	if err != nil {
		return nil, err
	}
	s := &Server{cfg, auth, store, provider, git}
	private := http.NewServeMux()
	provider.Register(private)
	private.HandleFunc("GET /api/session", func(w http.ResponseWriter, r *http.Request) { s.session(w, r.Header.Get("X-Device")) })
	private.HandleFunc("DELETE /api/session", s.logout)
	private.HandleFunc("GET /api/tree", func(w http.ResponseWriter, r *http.Request) {
		entries, cursor := store.Tree()
		respond(w, map[string]any{"entries": nonnull(entries), "cursor": cursor})
	})
	private.HandleFunc("GET /api/files/{id}", s.file)
	private.HandleFunc("GET /api/files/{id}/threads", s.file)
	private.HandleFunc("GET /api/files/{id}/history", func(w http.ResponseWriter, r *http.Request) {
		before := int64(0)
		if raw := r.URL.Query().Get("before"); raw != "" {
			n, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || n < 0 {
				fail(w, 400, "Invalid history cursor")
				return
			}
			before = n
		}
		v, err := store.HistoryPage(r.PathValue("id"), before, 30)
		if err != nil {
			problem(w, err)
			return
		}
		respond(w, nonnull(v))
	})
	private.HandleFunc("GET /api/files/{id}/links", func(w http.ResponseWriter, r *http.Request) {
		v := store.Links(r.PathValue("id"))
		v.Inbound = nonnull(v.Inbound)
		v.Outbound = nonnull(v.Outbound)
		respond(w, v)
	})
	private.HandleFunc("GET /api/search", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		hits := store.SearchContext(r.Context(), q.Get("q"), q.Get("folder"))
		respond(w, nonnull(hits))
	})
	private.HandleFunc("GET /api/tags", func(w http.ResponseWriter, r *http.Request) { respond(w, store.Tags()) })
	private.HandleFunc("GET /api/tags/{name...}", func(w http.ResponseWriter, r *http.Request) {
		respond(w, store.Tagged(r.PathValue("name")))
	})
	private.HandleFunc("DELETE /api/trash", func(w http.ResponseWriter, r *http.Request) {
		if err := store.ClearTrash(); err != nil {
			fail(w, 500, "Could not empty trash")
			return
		}
		respond(w, map[string]bool{"ok": true})
	})
	private.HandleFunc("POST /api/sync", s.sync)
	private.HandleFunc("POST /api/files/{id}/restore", s.restore)
	private.HandleFunc("GET /api/changes", s.changes)
	private.HandleFunc("GET /api/events", s.events)
	private.HandleFunc("POST /api/assets", s.upload)
	private.HandleFunc("GET /api/assets/{id}", s.asset)
	private.HandleFunc("GET /api/git/status", func(w http.ResponseWriter, r *http.Request) { respond(w, git.Status()) })
	private.HandleFunc("POST /api/git/sync", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Confirm bool `json:"confirm"`
		}
		if !decode(w, r, &in, 1024) {
			return
		}
		if err := git.Sync(r.Context(), in.Confirm); err != nil {
			fail(w, 409, "Checkpoint or remote sync failed. See Git status.")
			return
		}
		respond(w, git.Status())
	})
	go store.RunRetention(ctx)
	files := http.FileServerFS(web)
	// Video players and oEmbed addresses of other sites: see web/src/editor/hosted.ts.
	appPolicy := `default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: https: http: data:; media-src 'self' blob: https: http:; font-src 'self' data:; connect-src 'self' blob: https://www.youtube.com/oembed https://vimeo.com/api/oembed.json; manifest-src 'self'; frame-src ` + cfg.Origin + `/embed.html https://www.youtube-nocookie.com/embed/ https://player.vimeo.com/video/; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// Firefox can send Origin: null for same-origin POSTs under
		// no-referrer. Keep the CSRF check strict without leaking external URLs.
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", appPolicy)
		if r.URL.Path == "/healthz" {
			w.WriteHeader(200)
			return
		}
		if strings.Contains(strings.ToLower(r.URL.EscapedPath()), "%2f") || strings.ContainsAny(r.URL.Path, "\\\x00") || path.Clean(r.URL.Path) != r.URL.Path {
			fail(w, 400, "Invalid path")
			return
		}
		if r.URL.Path == "/mcp" || strings.HasPrefix(r.URL.Path, "/.well-known/") {
			mcp.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			if origin := r.Header.Get("Origin"); origin != "" && origin != cfg.Origin {
				fail(w, 403, "Origin mismatch")
				return
			}
			if r.Method != "GET" && r.Method != "HEAD" && (r.Header.Get("X-Folio") != "1" || r.Header.Get("Origin") != cfg.Origin) {
				fail(w, 403, "Missing same-origin authorization")
				return
			}
			if r.URL.Path == "/api/session" && r.Method == "POST" {
				s.login(w, r)
				return
			}
			device := auth.device(r)
			if device == "" {
				fail(w, 401, "Sign in to sync")
				return
			}
			r.Header.Set("X-Device", device)
			private.ServeHTTP(w, r)
			return
		}
		if r.URL.Path == "/embed.html" {
			// Only the isolated document may run inline scripts. Enforce an
			// opaque origin even when the bootstrap is visited directly.
			w.Header().Set("Content-Security-Policy", `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`)
			w.Header().Set("Referrer-Policy", "no-referrer")
		} else if r.URL.Path == "/" || strings.HasPrefix(r.URL.Path, "/n/") {
			r.URL.Path = "/"
		} else if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public,max-age=31536000,immutable")
		} else if strings.HasSuffix(r.URL.Path, ".webmanifest") {
			// Go doesn't know the type, and nosniff keeps browsers from guessing.
			w.Header().Set("Content-Type", "application/manifest+json")
		}
		files.ServeHTTP(w, r)
	}), nil
}
func nonnull[T any](a []T) []T {
	if a == nil {
		return []T{}
	}
	return a
}
func respond(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.MarshalWrite(w, v)
}
func fail(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.MarshalWrite(w, map[string]string{"error": msg})
}
func problemDetails(err error) (int, string) {
	switch {
	case errors.Is(err, vault.ErrNotFound):
		return 404, "Item not found"
	case errors.Is(err, vault.ErrStale):
		return 409, "Revision changed"
	default:
		return 422, "Operation rejected: " + err.Error()
	}
}
func problem(w http.ResponseWriter, err error) {
	status, message := problemDetails(err)
	fail(w, status, message)
}

type syncFailure struct {
	Error      string          `json:"error"`
	FailedOpID string          `json:"failedOpId"`
	Receipts   []vault.Receipt `json:"receipts"`
	Purged     bool            `json:"purged,omitempty"`
}

func decode(w http.ResponseWriter, r *http.Request, v any, limit int64) bool {
	if json.UnmarshalRead(http.MaxBytesReader(w, r.Body, limit), v, json.RejectUnknownMembers(true)) != nil {
		fail(w, 400, "Invalid request or size limit exceeded")
		return false
	}
	return true
}
func (s *Server) file(w http.ResponseWriter, r *http.Request) {
	doc, err := s.store.Read(r.PathValue("id"))
	if err != nil {
		problem(w, err)
		return
	}
	doc.Threads = nonnull(doc.Threads)
	if strings.HasSuffix(r.URL.Path, "/threads") {
		respond(w, doc.Threads)
		return
	}
	respond(w, doc)
}
func (s *Server) apply(r *http.Request, op vault.Operation) (vault.Receipt, error) {
	if op.DeviceID != "" && op.DeviceID != r.Header.Get("X-Device") {
		return vault.Receipt{}, errors.New("device mismatch")
	}
	op.DeviceID = r.Header.Get("X-Device")
	op.Source = "browser"
	return s.store.Apply(op)
}
func (s *Server) sync(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Operations []vault.Operation `json:"operations"`
	}
	if !decode(w, r, &in, 32<<20) {
		return
	}
	if len(in.Operations) == 0 || len(in.Operations) > 100 {
		fail(w, 400, "Send 1–100 operations")
		return
	}
	receipts := make([]vault.Receipt, 0, len(in.Operations))
	var cursor int64
	for _, op := range in.Operations {
		if r.Context().Err() != nil {
			return
		}
		var receipt vault.Receipt
		var err error
		if op.Kind == "asset" {
			err = errors.New("Use /api/assets")
		} else {
			receipt, err = s.apply(r, op)
		}
		if err != nil {
			status, message := problemDetails(err)
			if op.Kind == "asset" {
				status, message = 400, "Use /api/assets"
			}
			purged, _ := s.store.Purged(op.EntityID)
			if purged {
				message = "Item permanently deleted"
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_ = json.MarshalWrite(w, syncFailure{Error: message, FailedOpID: op.OpID, Receipts: receipts, Purged: purged})
			return
		}
		receipts = append(receipts, receipt)
		cursor = max(cursor, receipt.Cursor)
	}
	respond(w, map[string]any{"receipts": receipts, "cursor": cursor})
}
func (s *Server) restore(w http.ResponseWriter, r *http.Request) {
	var op vault.Operation
	if !decode(w, r, &op, 8192) {
		return
	}
	op.Kind = "restore"
	op.EntityID = r.PathValue("id")
	v, err := s.apply(r, op)
	if err != nil {
		problem(w, err)
		return
	}
	respond(w, v)
}
func (s *Server) changes(w http.ResponseWriter, r *http.Request) {
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err != nil || after < 0 {
		fail(w, 400, "Invalid cursor")
		return
	}
	receipts, err := s.store.Changes(after, 100)
	if errors.Is(err, vault.ErrRefresh) {
		fail(w, 410, "Refresh manifest")
		return
	}
	if err != nil {
		problem(w, err)
		return
	}
	cursor := after
	if len(receipts) > 0 {
		cursor = receipts[len(receipts)-1].Cursor
	}
	respond(w, map[string]any{"receipts": nonnull(receipts), "cursor": cursor})
}
func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	events, cancel := s.store.Subscribe()
	defer cancel()
	tick := time.NewTicker(20 * time.Second)
	defer tick.Stop()
	controller := http.NewResponseController(w)
	msg := "data: {}\n\n"
	for {
		if _, err := io.WriteString(w, msg); err != nil || controller.Flush() != nil {
			return
		}
		select {
		case <-r.Context().Done():
			return
		case _, ok := <-events:
			if !ok {
				return
			}
			msg = "data: {}\n\n"
		case <-tick.C:
			msg = ": keepalive\n\n"
		}
		if s.auth.device(r) == "" {
			return
		}
	}
}
func (s *Server) upload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, s.cfg.UploadLimit+(1<<20))
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		fail(w, 413, "Invalid or oversized upload")
		return
	}
	defer r.MultipartForm.RemoveAll()
	var op vault.Operation
	if json.Unmarshal([]byte(r.FormValue("operation")), &op) != nil {
		fail(w, 400, "Missing operation")
		return
	}
	op.Kind = "asset"
	file, h, err := r.FormFile("file")
	if err != nil {
		fail(w, 400, "Missing file")
		return
	}
	defer file.Close()
	if h.Size > s.cfg.UploadLimit {
		fail(w, 413, "File too large")
		return
	}
	op.Data, err = io.ReadAll(file)
	if err != nil {
		fail(w, 400, "Incomplete upload")
		return
	}
	v, err := s.apply(r, op)
	if err != nil {
		problem(w, err)
		return
	}
	respond(w, v)
}

var inlineMedia = map[string]string{".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".gif": "image/gif", ".png": "image/png", ".webp": "image/webp", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".ogv": "video/ogg"}

func (s *Server) asset(w http.ResponseWriter, r *http.Request) {
	f, entry, err := s.store.Asset(r.PathValue("id"))
	if err != nil {
		problem(w, err)
		return
	}
	defer f.Close()
	typ := inlineMedia[strings.ToLower(path.Ext(entry.Path))]
	disposition := "inline"
	if typ == "" || r.URL.Query().Has("download") {
		typ = "application/octet-stream"
		disposition = "attachment"
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": path.Base(entry.Path)}))
	w.Header().Set("ETag", fmt.Sprintf(`"%s"`, entry.Hash))
	http.ServeContent(w, r, entry.Path, time.Time{}, f)
}
