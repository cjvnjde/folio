package bridge

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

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
	note := call(t, client, "read", fields{"id": w.entries["Shared/note.md"].ID}, "")
	if note["text"] != "needle one" {
		t.Fatal("stdio lost Markdown")
	}
	call(t, client, "read", fields{"id": w.entries["Shared2/hidden.md"].ID}, "not_found")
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
	args := importArgs{change: change{Key: "from-device"}, Path: "Shared/Example.zip", Source: "example.zip"}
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
	if e := call(t, client, "lookup", fields{"path": args.Path}, "")["entry"].(map[string]any); e["hash"] != digest(raw) || e["id"] != file["id"] {
		t.Fatal(e)
	}
}
