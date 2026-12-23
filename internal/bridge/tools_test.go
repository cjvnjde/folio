package bridge

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio/internal/backup"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Run the actual stdio transport with no vault directory or server config in
// the child. This exercises both JSON-RPC hops and the forwarded error body.
func TestStdioScope(t *testing.T) {
	if os.Getenv("FOLIO_TEST_STDIO_CHILD") == "1" {
		cfg := ClientConfig{Socket: os.Getenv("SOCKET"), Token: os.Getenv("TOKEN"), UploadDir: os.Getenv("UPLOAD_DIR")}
		if err := Stdio(t.Context(), cfg); err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	w := newWorkspace(t)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), exe, "-test.run=^TestStdioScope$")
	cmd.Env = []string{"FOLIO_TEST_STDIO_CHILD=1", "TOKEN=reader", "SOCKET=" + w.socket}
	client, err := mcp.NewClient(implementation, nil).Connect(t.Context(), &mcp.CommandTransport{Command: cmd}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	note := call(t, client, "read", noteArgs{w.entries["Shared/note.md"].ID}, "")
	if note["text"] != "needle one" {
		t.Fatal("stdio lost Markdown")
	}
	call(t, client, "read", noteArgs{w.entries["Shared2/hidden.md"].ID}, "not_found")
	for tool, err := range client.Tools(t.Context(), nil) {
		if err != nil {
			t.Fatal(err)
		}
		if tool.Name == "import_asset" {
			t.Fatal("import enabled without client opt-in")
		}
	}

	// Only the stdio process can read the designated upload directory.
	dir := t.TempDir()
	raw := bytes.Repeat([]byte{0, 255}, partLimit/2+1)
	if err := os.WriteFile(filepath.Join(dir, "example.zip"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(outside, []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "escape")); err != nil {
		t.Fatal(err)
	}
	upload := exec.CommandContext(t.Context(), exe, "-test.run=^TestStdioScope$")
	upload.Env = []string{"FOLIO_TEST_STDIO_CHILD=1", "TOKEN=editor", "SOCKET=" + w.socket, "UPLOAD_DIR=" + dir}
	uploader, err := mcp.NewClient(implementation, nil).Connect(t.Context(), &mcp.CommandTransport{Command: upload}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer uploader.Close()
	args := importArgs{change: change{Key: "from-device"}, pathArgs: pathArgs{"Shared/Example.zip"}, Source: "example.zip"}
	for _, source := range []string{"../example.zip", "escape", ".hidden"} {
		bad := args
		bad.Source = source
		if r, err := uploader.CallTool(t.Context(), &mcp.CallToolParams{Name: "import_asset", Arguments: bad}); err != nil || !r.IsError {
			t.Fatalf("accepted %s: %v %v", source, r, err)
		}
	}
	file := call(t, uploader, "import_asset", args, "")
	if replay := call(t, uploader, "import_asset", args, ""); replay["id"] != file["id"] {
		t.Fatal(replay)
	}
	if e := call(t, client, "lookup", args.pathArgs, "")["entry"].(map[string]any); e["hash"] != digest(raw) || e["id"] != file["id"] {
		t.Fatal(e)
	}
}

// testSocket returns a socket path short enough for the kernel. A Unix socket
// address holds about 100 bytes (104 on macOS, 108 on Linux), and t.TempDir()
// spends most of them on the test's name.
func testSocket(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "mcp")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.RemoveAll(dir); err != nil {
			t.Error(err)
		}
	})
	return filepath.Join(dir, "test.sock")
}

const uploadLimit = 64 << 20

// workspace is a vault with three notes, served on a private socket. Each agent
// is named after what its token may do; all but "operator" and "unrestricted"
// are confined to Shared.
type workspace struct {
	store   *vault.Store
	git     *backup.Worker
	entries map[string]vault.Entry // by path, as they were at the start
	socket  string
}

func newWorkspace(t *testing.T) workspace {
	t.Helper()
	dir := t.TempDir()
	for path, text := range map[string]string{
		"Shared/note.md":    "needle one",
		"Shared/ref.md":     "see [note](note.md)",
		"Shared2/hidden.md": "secret needle [link](../Shared/note.md)",
	} {
		p := filepath.Join(dir, "vault", path)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	git, err := backup.New(dir, s, backup.Config{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := git.Close(); err != nil {
			t.Error(err)
		}
	})
	socket := testSocket(t)
	grants, _ := json.Marshal([]grant{
		{TokenSHA256: digest("reader"), Scopes: []string{"read"}, Folder: "Shared"},
		{TokenSHA256: digest("editor"), Scopes: []string{"read", "write"}, Folder: "Shared"},
		{TokenSHA256: digest("commenter"), Scopes: []string{"comment"}, Folder: "Shared"},
		{TokenSHA256: digest("operator"), Scopes: []string{"read", "write", "comment", "purge", "git"}},
		{TokenSHA256: digest("unrestricted"), Scopes: []string{"write"}},
	})
	h, err := New(t.Context(), Config{Grants: string(grants), Socket: socket, Origin: "https://notes.example", UploadLimit: uploadLimit}, s, git)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/mcp", nil)
	r.Header.Set("Authorization", "Bearer reader")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 404 {
		t.Fatal("local credentials exposed a remote endpoint")
	}
	tree, _ := s.Tree()
	entries := map[string]vault.Entry{}
	for _, e := range tree {
		entries[e.Path] = e
	}
	return workspace{s, git, entries, socket}
}

// client connects as the agent with this token.
func (w workspace) client(t *testing.T, token string) *mcp.ClientSession {
	t.Helper()
	client, err := connect(t.Context(), ClientConfig{Socket: w.socket, Token: token})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.Close() })
	return client
}

func call(t *testing.T, c *mcp.ClientSession, name string, args any, code string) map[string]any {
	t.Helper()
	r, err := c.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatal(err)
	}
	out, ok := r.StructuredContent.(map[string]any)
	got, _ := out["code"].(string)
	if !ok || r.IsError != (code != "") || got != code {
		t.Fatalf("%s: want code %q; got %+v", name, code, r)
	}
	return out
}

func TestScopesAndExcerpts(t *testing.T) {
	w := newWorkspace(t)
	if bad, err := connect(t.Context(), ClientConfig{Socket: w.socket, Token: "wrong"}); err == nil {
		bad.Close()
		t.Fatal("accepted invalid credential")
	}
	reader := w.client(t, "reader")
	note := w.entries["Shared/note.md"]
	hidden := w.entries["Shared2/hidden.md"]
	for _, q := range []struct {
		name string
		args any
		want string
	}{
		{"list", listArgs{}, "Shared/note.md"},
		{"search", searchArgs{Query: "needle"}, "needle one"},
		{"backlinks", noteArgs{note.ID}, "Shared/ref.md"},
	} {
		out := call(t, reader, q.name, q.args, "")
		raw, _ := json.Marshal(out)
		text := string(raw)
		if !strings.Contains(text, q.want) || strings.Contains(text, "Shared2") || strings.Contains(text, "secret") || strings.Contains(text, hidden.ID) {
			t.Errorf("unexpected %s: %s", q.name, text)
		}
	}
	for _, name := range []string{"read", "list_threads", "backlinks"} {
		call(t, reader, name, noteArgs{hidden.ID}, "not_found")
	}
	call(t, reader, "list", listArgs{Folder: "Shared/../Shared2"}, "invalid_folder")
	call(t, reader, "create_note", createArgs{change{0, "create"}, "Shared/new.md", "text"}, "insufficient_scope")
	editor := w.client(t, "editor")
	call(t, editor, "create_note", createArgs{change{0, "create"}, "Shared/../else.md", "text"}, "invalid_destination")
	call(t, editor, "patch_note", patchArgs{change{hidden.Revision, "patch"}, noteArgs{hidden.ID}, "secret", "new"}, "not_found")
	call(t, editor, "move_note", moveArgs{change{note.Revision, "move"}, noteArgs{note.ID}, "Shared/renamed.md"}, "unrestricted_folder_required")
}

func TestRevisionAndReplay(t *testing.T) {
	w := newWorkspace(t)
	client := w.client(t, "editor")
	create := createArgs{change{0, "create"}, "Shared/new.md", "alpha alpha"}
	created := call(t, client, "create_note", create, "")
	id := created["id"].(string)
	doc, err := w.store.Read(id)
	if err != nil {
		t.Fatal(err)
	}
	patch := patchArgs{change{doc.Revision, "patch"}, noteArgs{id}, "alpha", "beta"}
	call(t, client, "patch_note", patch, "text_mismatch")
	patch.ExpectedText = "alpha alpha"
	updated := call(t, client, "patch_note", patch, "")
	stale := patch
	stale.Key = "stale"
	stale.Replacement = "must not overwrite"
	rejected := call(t, client, "patch_note", stale, "stale_revision")
	if rejected["currentRevision"] != updated["revision"] {
		t.Fatal("missing conflict head")
	}
	if got := call(t, client, "patch_note", patch, ""); got["revision"] != updated["revision"] {
		t.Fatal("retry changed revision")
	}
	patch.Replacement = "other"
	call(t, client, "patch_note", patch, "idempotency_conflict")
	if got := call(t, client, "create_note", create, ""); got["revision"] != created["revision"] {
		t.Fatal("create replay lost initial receipt")
	}
	out := call(t, client, "read", noteArgs{id}, "")
	if out["text"] != "beta" {
		t.Fatalf("unexpected document: %v", out)
	}
	latest, err := w.store.Read(id)
	if err != nil {
		t.Fatal(err)
	}
	writer := w.client(t, "unrestricted")
	call(t, writer, "move_note", moveArgs{change{latest.Revision, "move"}, noteArgs{id}, "renamed.md"}, "")
	call(t, client, "read", noteArgs{id}, "not_found")
}

func TestThreadScopeAndRetry(t *testing.T) {
	w := newWorkspace(t)
	note := w.entries["Shared/note.md"]
	now := time.Now().UTC()
	r, err := w.store.Apply(vault.Operation{Kind: "thread", OpID: "thread", EntityID: note.ID, DeviceID: "browser", DeviceSequence: 1, EditedAt: now, BaseRevision: note.Revision,
		Thread: &vault.Thread{ID: "thread", DocumentID: note.ID, BaseRevision: note.Revision, From: 0, To: 6, Quote: "needle", Visible: "needle", Status: "open", UpdatedAt: now,
			Messages: []vault.Message{{ID: "first", Author: "owner", Text: "Review", At: now}}}})
	if err != nil {
		t.Fatal(err)
	}
	c := w.client(t, "commenter")
	call(t, c, "read", noteArgs{note.ID}, "insufficient_scope")
	args := replyArgs{threadArgs{change{r.Revision, "reply"}, noteArgs{note.ID}, "thread"}, "Done"}
	call(t, c, "reply", args, "")
	call(t, c, "reply", args, "")
	doc, err := w.store.Read(note.ID)
	if err != nil {
		t.Fatal(err)
	}
	call(t, c, "resolve", threadArgs{change{doc.Revision, "resolve"}, noteArgs{note.ID}, "thread"}, "")
	reader := w.client(t, "reader")
	threads := call(t, reader, "list_threads", noteArgs{note.ID}, "")
	data, _ := json.Marshal(threads)
	if strings.Count(string(data), `"Done"`) != 1 || !strings.Contains(string(data), `"status":"resolved"`) {
		t.Errorf("wrong discussion: %s", data)
	}
}
