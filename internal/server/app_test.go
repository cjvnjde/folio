package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"folio/internal/ai"
	"folio/internal/backup"
	"folio/internal/secrets"
	"folio/internal/vault"
)

const (
	testOrigin   = "https://folio.example"
	testPassword = "a temporary test phrase"
)

// Hashing a password is slow on purpose, so all tests share one.
var testHash = sync.OnceValues(func() (string, error) { return PasswordHash(testPassword) })

// app is a workspace on an empty vault with one browser in front of it.
type app struct {
	t       *testing.T
	dir     string // of the data
	handler http.Handler
	store   *vault.Store
	cookies []*http.Cookie
	device  string
	changes int64 // numbers the browser's operations
}

func newApp(t *testing.T) *app {
	t.Helper()
	return appWith(t, backup.Config{})
}

func appWith(t *testing.T, checkpoints backup.Config) *app {
	t.Helper()
	hash, err := testHash()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	assistant, err := ai.New(ai.Settings{
		Secrets:   secrets.Config{StateDir: filepath.Join(dir, "state")},
		MaxCalls:  32,
		MaxOutput: 64 << 10,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	git, err := backup.New(dir, store, checkpoints)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		// Closing makes a last sync, which can't reach a made-up remote.
		if err := git.Close(); err != nil && checkpoints.URL == "" {
			t.Error(err)
		}
		assistant.Close()
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	files := fstest.MapFS{
		"index.html":                    {Data: []byte("the app")},
		"embed.html":                    {Data: []byte("an embedded page")},
		"manifest.webmanifest":          {Data: []byte("{}")},
		"manifest-dark.webmanifest":     {Data: []byte("{}")},
		"assets/index-abc.js":           {Data: []byte("script")},
		"assets/spelling.worker-abc.js": {Data: []byte("worker")},
		"assets/pdfMaker.worker-abc.js": {Data: []byte("worker")},
	}
	handler, err := New(
		Config{Origin: testOrigin, VaultName: "private", UploadLimit: 1024, PasswordHash: hash},
		Services{Vault: store, AI: assistant, Git: git, MCP: http.NotFoundHandler(), App: files},
	)
	if err != nil {
		t.Fatal(err)
	}
	return &app{t: t, dir: dir, handler: handler, store: store}
}

// signedIn returns an app whose browser has a session.
func signedIn(t *testing.T) *app {
	t.Helper()
	a := newApp(t)
	a.signIn(false)
	return a
}

// request is what the app's own page would send.
func (a *app) request(method, route, body string) *http.Request {
	r := httptest.NewRequest(method, testOrigin+route, strings.NewReader(body))
	r.Header.Set("Origin", testOrigin)
	r.Header.Set("X-Folio", "1")
	r.Header.Set("Content-Type", "application/json")
	for _, c := range a.cookies {
		r.AddCookie(c)
	}
	return r
}

func (a *app) send(r *http.Request, want int) *httptest.ResponseRecorder {
	a.t.Helper()
	w := httptest.NewRecorder()
	a.handler.ServeHTTP(w, r)
	if w.Code != want {
		a.t.Fatalf("%s %s: got %d, want %d: %s", r.Method, r.URL.Path, w.Code, want, w.Body)
	}
	return w
}

func (a *app) call(method, route, body string, want int) *httptest.ResponseRecorder {
	a.t.Helper()
	return a.send(a.request(method, route, body), want)
}

func (a *app) signIn(remember bool) *httptest.ResponseRecorder {
	a.t.Helper()
	w := a.call("POST", "/api/session", encode(a.t, LoginRequest{Password: testPassword, Remember: remember}), 200)
	a.cookies = w.Result().Cookies()
	a.device = decode[Session](a.t, w).DeviceID
	return w
}

// change sends one operation of the signed-in browser.
func (a *app) change(op vault.Operation, want int) *httptest.ResponseRecorder {
	a.t.Helper()
	return a.call("POST", "/api/sync", encode(a.t, SyncRequest{Operations: []vault.Operation{a.stamp(op)}}), want)
}

// stamp fills in what identifies an operation, unless the test already did.
func (a *app) stamp(op vault.Operation) vault.Operation {
	if op.OpID == "" {
		a.changes++
		op.OpID, op.DeviceSequence = random(), a.changes
	}
	if op.DeviceID == "" {
		op.DeviceID = a.device
	}
	if op.EditedAt.IsZero() {
		op.EditedAt = time.Now().UTC()
	}
	return op
}

func (a *app) createNote(path, text string) vault.Receipt {
	a.t.Helper()
	w := a.change(vault.Operation{Kind: vault.OpKindCreate, FileKind: vault.KindNote, EntityID: random(), Path: path, Text: text}, 200)
	return decode[Page](a.t, w).Receipts[0]
}

func encode(t *testing.T, v any) string {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func decode[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatalf("%s: %v", w.Body, err)
	}
	return v
}
