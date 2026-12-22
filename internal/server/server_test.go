package server

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"folio/internal/ai"
	"folio/internal/backup"
	"folio/internal/vault"
)

func TestPrivateWorkspace(t *testing.T) {
	const origin = "https://folio.example"
	const pass = "a temporary test phrase"
	hash, err := PasswordHash(pass)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"OWNER_PASSWORD_HASH_FILE", "AI_API_KEY_FILE", "AI_BASE_URL", "MCP_GRANTS", "MCP_ISSUER", "GIT_URL", "GIT_MODE"} {
		t.Setenv(name, "")
	}
	t.Setenv("OWNER_PASSWORD_HASH", hash)
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	aiService, err := ai.New(dir, store)
	if err != nil {
		t.Fatal(err)
	}
	defer aiService.Close()
	git, err := backup.New(dir, store)
	if err != nil {
		t.Fatal(err)
	}
	defer git.Close()
	h, err := New(t.Context(), Config{Origin: origin, VaultName: "private", UploadLimit: 1024}, store, aiService, git, fstest.MapFS{"index.html": {Data: []byte("sign in")}, "manifest.webmanifest": {Data: []byte("{}")}, "manifest-dark.webmanifest": {Data: []byte("{}")}})
	if err != nil {
		t.Fatal(err)
	}
	var cookies []*http.Cookie
	call := func(method, route, from, body, typ string, code int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, origin+route, strings.NewReader(body))
		r.Header.Set("Origin", from)
		r.Header.Set("X-Folio", "1")
		r.Header.Set("Content-Type", typ)
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s %s: got %d want %d: %s", method, route, w.Code, code, w.Body.String())
		}
		return w
	}
	for _, route := range []string{"/api/tree", "/api/search", "/api/tags", "/api/tags/x", "/api/files/id", "/api/events", "/api/git/status", "/api/assets/id", "/api/ai/models", "/api/ai/runs/id/events", "/api/files/id/chat", "/api/files/id/history"} {
		call("GET", route, origin, "", "", 401)
	}
	// A phone reads the manifest before sign-in to offer installing the app.
	for _, route := range []string{"/manifest.webmanifest", "/manifest-dark.webmanifest"} {
		if typ := call("GET", route, origin, "", "", 200).Header().Get("Content-Type"); typ != "application/manifest+json" {
			t.Fatalf("%s type: %q", route, typ)
		}
	}
	call("PUT", "/api/ai/models", origin, `{}`, "application/json", 401)
	call("GET", "/api/files/a%2fb", origin, "", "", 400)
	call("DELETE", "/api/trash", origin, "", "", 401)
	call("POST", "/api/session", "https://other.example", `{"password":"`+pass+`"}`, "application/json", 403)
	login := func(remember bool) string {
		body, _ := json.Marshal(map[string]any{"password": pass, "remember": remember})
		w := call("POST", "/api/session", origin, string(body), "application/json", 200)
		cookies = w.Result().Cookies()
		if len(cookies) != 2 {
			t.Fatal("expected session and device cookies")
		}
		for _, c := range cookies {
			if c.Name == cookieName && (c.MaxAge > 0) != remember {
				t.Fatal("session persistence did not match the sign-in choice")
			}
			if !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode {
				t.Fatal("unsafe cookies")
			}
		}
		var s struct {
			DeviceID string `json:"deviceId"`
		}
		if json.Unmarshal(w.Body.Bytes(), &s) != nil || s.DeviceID == "" {
			t.Fatal("device missing")
		}
		return s.DeviceID
	}
	device := login(false)
	// The browser iterates lists as they come: an empty one is [], never null.
	for route, want := range map[string]string{
		"/api/search?q=nothing": `[]`, "/api/tags": `[]`, "/api/tags/none": `[]`,
		"/api/files/" + random() + "/links": `{"inbound":[],"outbound":[]}`,
	} {
		if got := strings.TrimSpace(call("GET", route, origin, "", "", 200).Body.String()); got != want {
			t.Fatalf("%s: got %s want %s", route, got, want)
		}
	}
	var empty Tree
	if raw := call("GET", "/api/tree", origin, "", "", 200).Body.String(); !strings.Contains(raw, `"entries":[]`) || json.Unmarshal([]byte(raw), &empty) != nil {
		t.Fatalf("empty tree: %s", raw)
	}
	call("PUT", "/api/ai/models", "", `{}`, "application/json", 403)
	call("PUT", "/api/ai/models", origin, `{}`, "application/json", 503)
	call("POST", "/api/sync", "", `{}`, "application/json", 403)
	op := vault.Operation{EntityID: random(), OpID: random(), DeviceID: device, DeviceSequence: 1, Kind: "create", FileKind: "note", Text: "# Test\r\n\r\nEmoji: 🌱 #été/a \r\n", Path: "Draft.md", EditedAt: time.Now().UTC()}
	syncOp := func(code int) string {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{"operations": []vault.Operation{op}})
		return call("POST", "/api/sync", origin, string(raw), "application/json", code).Body.String()
	}
	call("POST", "/api/sync", origin, `{"operations":[{"text":"\ud800"}]}`, "application/json", 400)
	var first vault.Receipt
	for i := range 2 {
		var page struct {
			Receipts []vault.Receipt `json:"receipts"`
		}
		if err := json.Unmarshal([]byte(syncOp(200)), &page); err != nil || len(page.Receipts) != 1 || page.Receipts[0].OpID != op.OpID {
			t.Fatal("missing operation receipt")
		}
		if i > 0 && page.Receipts[0] != first {
			t.Fatal("receipt changed after retry")
		}
		first = page.Receipts[0]
	}
	var saved vault.Document
	if err := json.Unmarshal(call("GET", "/api/files/"+op.EntityID, origin, "", "", 200).Body.Bytes(), &saved); err != nil || saved.Text != op.Text || saved.Revision != 1 {
		t.Fatal("note bytes or revision changed")
	}
	var tags []vault.Tag
	if err := json.Unmarshal(call("GET", "/api/tags", origin, "", "", 200).Body.Bytes(), &tags); err != nil || len(tags) != 1 || tags[0].Name != "été/a" {
		t.Fatalf("tags: %+v", tags)
	}
	var tagged []vault.Hit
	if err := json.Unmarshal(call("GET", "/api/tags/%C3%A9t%C3%A9/a", origin, "", "", 200).Body.Bytes(), &tagged); err != nil || len(tagged) != 1 || tagged[0].ID != op.EntityID {
		t.Fatalf("tagged notes: %+v", tagged)
	}
	op.DeviceID = "some-other-browser"
	syncOp(422)
	op.DeviceID = device
	op.Text += "changed"
	syncOp(422)
	op = vault.Operation{Kind: "asset", OpID: random(), EntityID: random(), DeviceID: device, DeviceSequence: 2, Path: "Example.svg", EditedAt: time.Now().UTC()}
	raw, _ := json.Marshal(op)
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	form.WriteField("operation", string(raw))
	part, _ := form.CreateFormFile("file", "Example.svg")
	io.WriteString(part, "<svg></svg>")
	form.Close()
	call("POST", "/api/assets", origin, body.String(), form.FormDataContentType(), 200)
	w := call("GET", "/api/assets/"+op.EntityID, origin, "", "", 200)
	if !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment") || w.Body.String() != "<svg></svg>" {
		t.Fatal("unsafe SVG delivery")
	}
	// Browsers, above all Safari, only play a video that is served as one.
	for ext, typ := range map[string]string{".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".ogv": "video/ogg"} {
		if inlineMedia[ext] != typ {
			t.Fatalf("%s served as %q", ext, inlineMedia[ext])
		}
	}
	const chat = `INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished) VALUES(?,?,'chat','@Example.svg','answer',1,2)`
	if _, err := store.DB().Exec(chat, "initial", first.ID); err != nil {
		t.Fatal(err)
	}
	op = vault.Operation{EntityID: first.ID, OpID: random(), DeviceID: device, DeviceSequence: 3, Kind: "trash", BaseRevision: first.Revision}
	syncOp(200)
	call("DELETE", "/api/trash", "", "", "", 403)
	call("GET", "/api/files/"+first.ID+"/history", origin, "", "", 200)
	var result struct {
		OK bool `json:"ok"`
	}
	if err := json.Unmarshal(call("DELETE", "/api/trash", origin, "", "", 200).Body.Bytes(), &result); err != nil || !result.OK {
		t.Fatal("missing trash acknowledgement")
	}
	call("GET", "/api/files/"+first.ID+"/history", origin, "", "", 404)
	if _, err := store.DB().Exec(chat, "late", first.ID); err != nil {
		t.Fatal(err)
	}
	var turns int
	if err := store.DB().QueryRow(`SELECT count(*) FROM ai_turns WHERE document_id=?`, first.ID).Scan(&turns); err != nil || turns != 0 {
		t.Fatalf("purged chat still present: %d, %v", turns, err)
	}
	call("GET", "/api/changes?after=0", origin, "", "", 410)
	var tree struct {
		Entries []vault.Entry `json:"entries"`
	}
	if err := json.Unmarshal(call("GET", "/api/tree", origin, "", "", 200).Body.Bytes(), &tree); err != nil || len(tree.Entries) != 1 || tree.Entries[0].Path != "Example.svg" {
		t.Fatalf("clearing trash should leave the live upload: %+v, %v", tree, err)
	}
	prefix := vault.Operation{EntityID: random(), OpID: random(), DeviceID: device, DeviceSequence: 5, Kind: "create", FileKind: "note", Path: "Independent.md", Text: "saved"}
	stale := vault.Operation{EntityID: first.ID, OpID: random(), DeviceID: device, DeviceSequence: 6, Kind: "edit", BaseRevision: 1, Text: "kept locally"}
	batch, _ := json.Marshal(map[string]any{"operations": []vault.Operation{prefix, stale}})
	var rejected SyncFailure
	if err := json.Unmarshal(call("POST", "/api/sync", origin, string(batch), "application/json", 404).Body.Bytes(), &rejected); err != nil || rejected.FailedOpID != stale.OpID || !rejected.Purged || len(rejected.Receipts) != 1 || rejected.Receipts[0].OpID != prefix.OpID {
		t.Fatalf("missing partial acknowledgements: %+v %v", rejected, err)
	}
	if _, err := store.DB().Exec(`UPDATE folio_sessions SET expires=0`); err != nil {
		t.Fatal(err)
	}
	call("GET", "/api/tree", origin, "", "", 401)
	if login(true) != device {
		t.Fatal("expired login orphaned pending edits")
	}
	if err := ResetPassword(store.DB(), "a new temporary test phrase"); err != nil {
		t.Fatal(err)
	}
	call("GET", "/api/tree", origin, "", "", 401)
	call("POST", "/api/session", origin, `{"password":"`+pass+`"}`, "application/json", 401)
}
