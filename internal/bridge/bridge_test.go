package bridge

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"folio/internal/backup"
	"folio/internal/pdf/pdftest"
	"folio/internal/tools"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const uploadLimit = 64 << 20

// workspace is a vault with three notes, served on a private socket. Each agent
// is named after what its token may do; all but "operator" and "unrestricted"
// are confined to Shared.
type workspace struct {
	store   *vault.Store
	git     *backup.Worker
	entries map[string]vault.Entry // by path, as they were at the start
	socket  string
	screens *tools.Screens
}

func newWorkspace(t *testing.T, settings ...func(*Config)) workspace {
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
	socket, screens := testSocket(t), tools.NewScreens()
	grants, _ := json.Marshal([]grant{
		{TokenSHA256: digest("reader"), Scopes: []string{"read"}, Folder: "Shared"},
		{TokenSHA256: digest("editor"), Scopes: []string{"read", "write"}, Folder: "Shared"},
		{TokenSHA256: digest("commenter"), Scopes: []string{"comment"}, Folder: "Shared"},
		{TokenSHA256: digest("operator"), Scopes: []string{"read", "write", "comment", "purge", "git"}},
		{TokenSHA256: digest("unrestricted"), Scopes: []string{"write"}},
	})
	config := Config{Grants: string(grants), Socket: socket, Origin: "https://notes.example", UploadLimit: uploadLimit, Screens: screens, Web: tools.WebConfig{PDFs: pdftest.Reader()}}
	for _, set := range settings {
		set(&config)
	}
	h, err := New(t.Context(), config, s, git)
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
	return workspace{s, git, entries, socket, screens}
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

type fields = map[string]any

// changing adds what every change carries to the arguments of a tool.
func changing(revision any, key string, args fields) fields {
	args["expectedRevision"], args["idempotencyKey"] = revision, key
	return args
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
