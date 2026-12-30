package bridge

import (
	"bytes"
	"encoding/base64"
	"slices"
	"testing"

	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func resourceNames(t *testing.T, c *mcp.ClientSession) []string {
	t.Helper()
	var names []string
	for r, err := range c.Resources(t.Context(), nil) {
		if err != nil {
			t.Fatal(err)
		}
		if r.URI != resourceURI(r.Name) {
			t.Fatalf("uri %q does not match path %q", r.URI, r.Name)
		}
		names = append(names, r.Name)
	}
	slices.Sort(names)
	return names
}

func TestResourcesFollowTheGrant(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	png := []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
	call(t, editor, "create_folder", map[string]any{"path": "Shared/a b", "expectedRevision": 0, "idempotencyKey": "dir"}, "")
	call(t, editor, "create_note", changing(0, "emoji", fields{"path": "Shared/a b/😀 idea.md", "text": "hello"}), "")
	call(t, editor, "upload_asset", map[string]any{"path": "Shared/pic.png", "dataBase64": base64.StdEncoding.EncodeToString(png), "expectedRevision": 0, "idempotencyKey": "pic"}, "")

	want := []string{"Shared/a b/😀 idea.md", "Shared/note.md", "Shared/pic.png", "Shared/ref.md"}
	if got := resourceNames(t, editor); !slices.Equal(got, want) {
		t.Fatalf("listed %v, want %v", got, want)
	}

	read := func(c *mcp.ClientSession, p string) (*mcp.ResourceContents, error) {
		r, err := c.ReadResource(t.Context(), &mcp.ReadResourceParams{URI: resourceURI(p)})
		if err != nil {
			return nil, err
		}
		return r.Contents[0], nil
	}
	if c, err := read(editor, "Shared/a b/😀 idea.md"); err != nil || c.Text != "hello" || c.MIMEType != "text/markdown" {
		t.Fatal(c, err)
	}
	if c, err := read(editor, "Shared/pic.png"); err != nil || !bytes.Equal(c.Blob, png) || c.MIMEType != "image/png" {
		t.Fatal(c, err)
	}
	for _, p := range []string{"Shared2/hidden.md", "Shared/missing.md", "Shared/../Shared2/hidden.md", "Shared"} {
		if _, err := read(editor, p); err == nil {
			t.Errorf("read %s outside the grant or vault", p)
		}
	}
	if _, err := editor.ReadResource(t.Context(), &mcp.ReadResourceParams{URI: "file:///etc/passwd"}); err == nil {
		t.Error("read a foreign URI")
	}

	// Without read scope nothing is listed or readable.
	commenter := w.client(t, "commenter")
	if got := resourceNames(t, commenter); len(got) != 0 {
		t.Fatal(got)
	}
	if _, err := read(commenter, "Shared/note.md"); err == nil {
		t.Fatal("read without read scope")
	}

	// An unrestricted grant sees every folder.
	operator := w.client(t, "operator")
	if got := resourceNames(t, operator); !slices.Contains(got, "Shared2/hidden.md") {
		t.Fatal(got)
	}

	// The stdio proxy relays the same view.
	clientSide, serverSide := mcp.NewInMemoryTransports()
	proxy := mcp.NewServer(implementation, nil)
	forwardResources(t.Context(), proxy, editor)
	if _, err := proxy.Connect(t.Context(), serverSide, nil); err != nil {
		t.Fatal(err)
	}
	relayed, err := mcp.NewClient(implementation, nil).Connect(t.Context(), clientSide, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer relayed.Close()
	if got := resourceNames(t, relayed); !slices.Equal(got, want) {
		t.Fatalf("proxy listed %v", got)
	}
	if c, err := read(relayed, "Shared/note.md"); err != nil || c.Text != "needle one" {
		t.Fatal(c, err)
	}
	if _, err := read(relayed, "Shared2/hidden.md"); err == nil {
		t.Fatal("proxy widened the grant")
	}
}

func TestReadResourceRejectsOversizedAsset(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	big := make([]byte, resourceMaxBytes+1)
	if _, err := w.store.Apply(vault.Operation{
		OpID: "op-big", DeviceID: "test", DeviceSequence: 1, Kind: vault.OpKindAsset, EntityID: "big-asset",
		Path: "Shared/big.bin", Data: big,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := editor.ReadResource(t.Context(), &mcp.ReadResourceParams{URI: resourceURI("Shared/big.bin")}); err == nil {
		t.Fatal("expected oversized asset resource read to be rejected")
	}
}
