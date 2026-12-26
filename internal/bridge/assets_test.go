package bridge

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	imagepkg "image"
	"image/png"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"folio/internal/pdf/pdftest"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestOldVersionsOfFilesStayScoped(t *testing.T) {
	w := newWorkspace(t)
	editor, operator := w.client(t, "editor"), w.client(t, "operator")
	upload := uploadArgs{uploadMeta: uploadMeta{change: change{Key: "file"}, Path: "Shared2/a.csv"}, Data: base64.StdEncoding.EncodeToString([]byte("a;b\n"))}
	file := call(t, operator, "upload_asset", upload, "")
	id := file["id"]
	patch := changing(file["revision"], "patch", fields{"id": id, "edits": []fields{{"expectedText": "b", "replacement": "c"}}})
	patched := call(t, operator, "patch_note", patch, "")
	old := fields{"id": id, "revision": file["revision"]}
	if text := call(t, operator, "read_asset", old, "")["text"]; text != "a;b\n" {
		t.Fatal(text)
	}
	call(t, editor, "read_asset", old, "not_found")
	moved := call(t, operator, "move_entry", changing(patched["revision"], "move", fields{"id": id, "path": "Shared/a.csv"}), "")
	// It was elsewhere at that time.
	call(t, editor, "read_asset", old, "not_found")
	if text := call(t, editor, "read_asset", fields{"id": id, "revision": moved["revision"]}, "")["text"]; text != "a;c\n" {
		t.Fatal(text)
	}
}

func TestAttachmentRoundTrip(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	note := w.entries["Shared/ref.md"]
	folder := call(t, editor, "create_folder", map[string]any{"path": "Shared/files", "expectedRevision": 0, "idempotencyKey": "mkdir"}, "")
	raw := []byte("PK\x03\x04\x00\xffarchive")
	args := uploadArgs{uploadMeta: uploadMeta{change: change{Key: "upload"}, Path: "Shared/files/A (1).zip", Total: int64(len(raw)), SHA: digest(raw)}, Data: base64.StdEncoding.EncodeToString(raw[:4])}
	call(t, w.client(t, "reader"), "upload_asset", args, "insufficient_scope")
	for range 2 {
		out := call(t, editor, "upload_asset", args, "")
		if out["nextOffset"] != json.Number("4") {
			t.Fatal(out)
		}
	}
	call(t, editor, "lookup", fields{"path": args.Path}, "not_found")
	wrong := args
	wrong.Data = base64.StdEncoding.EncodeToString([]byte("BAD!"))
	call(t, editor, "upload_asset", wrong, "idempotency_conflict")
	finish := args
	finish.Offset = 4
	finish.Data = base64.StdEncoding.EncodeToString(raw[4:])
	file := call(t, editor, "upload_asset", finish, "")
	for _, retry := range []uploadArgs{args, finish} {
		if out := call(t, editor, "upload_asset", retry, ""); out["id"] != file["id"] || out["revision"] != file["revision"] {
			t.Fatal(out)
		}
	}
	if hits := call(t, editor, "search", fields{"query": "(1).zip"}, "")["hits"].([]any); len(hits) != 1 {
		t.Fatal(hits)
	}
	download := map[string]any{"id": file["id"], "expectedRevision": file["revision"]}
	if data := call(t, editor, "read_asset", download, "")["dataBase64"]; data != base64.StdEncoding.EncodeToString(raw) {
		t.Fatal(data)
	}
	download["expectedRevision"] = 2
	call(t, editor, "read_asset", download, "stale_revision")
	attach := map[string]any{"id": note.ID, "expectedRevision": note.Revision, "fileId": file["id"], "idempotencyKey": "link"}
	for range 2 {
		call(t, editor, "attach_file", attach, "")
	}
	read := func() string { return call(t, editor, "read", fields{"id": note.ID}, "")["text"].(string) }
	if text := read(); !strings.HasSuffix(text, "\n\n[A (1).zip](files/A%20%281%29.zip)") || strings.Count(text, ".zip]") != 1 {
		t.Fatal(text)
	}
	call(t, editor, "move_entry", map[string]any{"id": file["id"], "expectedRevision": file["revision"], "path": "Shared/files/new.zip", "idempotencyKey": "rename"}, "")
	if text := read(); !strings.Contains(text, "(files/new.zip)") {
		t.Fatal(text)
	}
	trash := map[string]any{"id": folder["id"], "expectedRevision": folder["revision"], "idempotencyKey": "trash"}
	call(t, editor, "trash", trash, "folder_not_empty")
	trash["recursive"] = true
	gone := call(t, editor, "trash", trash, "")
	call(t, editor, "lookup", fields{"path": "Shared/files/new.zip"}, "not_found")
	call(t, editor, "restore", map[string]any{"id": gone["id"], "expectedRevision": gone["revision"], "idempotencyKey": "restore"}, "")
	restored := call(t, editor, "lookup", fields{"path": "Shared/files/new.zip"}, "")["entry"].(map[string]any)
	if restored["id"] != file["id"] {
		t.Fatal(restored)
	}
}

func TestAnAgentReadsPDFs(t *testing.T) {
	w := newWorkspace(t)
	client := w.client(t, "editor")
	raw := pdftest.File("A paper", "First", "Second")
	file := call(t, client, "upload_asset", fields{"path": "Shared/a.pdf", "dataBase64": base64.StdEncoding.EncodeToString(raw), "expectedRevision": 0, "idempotencyKey": "pdf"}, "")
	out := call(t, client, "read_asset", fields{"id": file["id"], "page": 2}, "")
	if out["text"] != "[Page 2]\nSecond" || out["title"] != "A paper" || out["pages"] != json.Number("2") || out["dataBase64"] != nil {
		t.Error(out)
	}
	if data := call(t, client, "read_asset", fields{"id": file["id"], "raw": true}, "")["dataBase64"]; data != base64.StdEncoding.EncodeToString(raw) {
		t.Error("no bytes")
	}
	shown, err := client.CallTool(t.Context(), &mcp.CallToolParams{Name: "read_asset", Arguments: fields{"id": file["id"], "show": []int{1}}})
	if err != nil || shown.IsError || len(shown.Content) != 2 || shown.Content[1].(*mcp.ImageContent).MIMEType != "image/jpeg" {
		t.Error(shown, err)
	}
	call(t, client, "read_asset", fields{"id": file["id"], "page": 3}, "invalid_arguments")
}

func TestReadAssetShowsImages(t *testing.T) {
	w := newWorkspace(t)
	client := w.client(t, "editor")
	encode := func(w, h int, noise bool) []byte {
		img := imagepkg.NewRGBA(imagepkg.Rect(0, 0, w, h))
		if noise {
			rand.NewChaCha8([32]byte{}).Read(img.Pix)
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			t.Fatal(err)
		}
		return buf.Bytes()
	}
	upload := func(path string, raw []byte) string {
		return call(t, client, "upload_asset", map[string]any{"path": path, "dataBase64": base64.StdEncoding.EncodeToString(raw), "expectedRevision": 0, "idempotencyKey": path}, "")["id"].(string)
	}
	read := func(args map[string]any) *mcp.CallToolResult {
		r, err := client.CallTool(t.Context(), &mcp.CallToolParams{Name: "read_asset", Arguments: args})
		if err != nil || r.IsError {
			t.Fatal(err, r)
		}
		return r
	}
	shown := func(r *mcp.CallToolResult) []byte {
		for _, c := range r.Content {
			if img, ok := c.(*mcp.ImageContent); ok {
				if img.MIMEType != "image/png" {
					t.Fatal(img.MIMEType)
				}
				return img.Data
			}
		}
		return nil
	}

	small := encode(4, 4, false)
	r := read(map[string]any{"id": upload("Shared/small.png", small)})
	if !bytes.Equal(shown(r), small) {
		t.Fatal("small image not shown")
	}
	if text := r.Content[0].(*mcp.TextContent).Text; strings.Contains(text, "dataBase64") || !strings.Contains(text, "small.png") {
		t.Fatal("text summary should describe the entry without repeating bytes:", text)
	}
	if r.StructuredContent.(map[string]any)["dataBase64"] != base64.StdEncoding.EncodeToString(small) {
		t.Fatal("structured output lost the bytes")
	}

	// A paged image is shown whole on the first page only.
	large := encode(400, 400, true)
	if len(large) <= 512<<10 {
		t.Fatal("test image fits in one page")
	}
	id := upload("Shared/large.png", large)
	first := read(map[string]any{"id": id})
	if !bytes.Equal(shown(first), large) {
		t.Fatal("paged image not shown whole")
	}
	next := first.StructuredContent.(map[string]any)["nextOffset"]
	if next == nil || shown(read(map[string]any{"id": id, "offset": next})) != nil {
		t.Fatal("image repeated on a later page")
	}

	if shown(read(map[string]any{"id": upload("Shared/manual.zip", []byte("PK\x03\x04"))})) != nil {
		t.Fatal("non-image shown as image")
	}
}

func TestAttachAtTheTop(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	note := call(t, editor, "create_note", changing(0, "note", fields{"path": "Shared/letter.md", "text": "# Dear Kim\nHello"}), "")
	call(t, editor, "attach_file", changing(note["revision"], "link", fields{"id": note["id"], "fileId": "Shared/note.md", "top": true}), "")
	if got := call(t, editor, "read", fields{"id": note["id"]}, "")["text"]; got != "# Dear Kim\n\n[note](note.md)\n\nHello" {
		t.Errorf("got %q", got)
	}
}

func TestAttachBelowTheParagraphOfAText(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	text := "Hello world\r\nsecond line\r\n\r\nEnd"
	note := call(t, editor, "create_note", changing(0, "note", fields{"path": "Shared/letter.md", "text": text}), "")
	attach := changing(note["revision"], "link", fields{"id": note["id"], "fileId": "Shared/note.md", "after": "Hello"})
	call(t, editor, "attach_file", attach, "")
	want := "Hello world\r\nsecond line\r\n\r\n[note](note.md)\r\n\r\nEnd"
	if got := call(t, editor, "read", fields{"id": note["id"]}, "")["text"]; got != want {
		t.Errorf("got %q", got)
	}
}

// The text of a PDF can be longer than its file, which is compressed.
func TestALongPDFIsReadToItsEnd(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	page := strings.Repeat("Many words. ", 200)
	data := pdftest.File("", append(slices.Repeat([]string{page}, 60), "The end")...)
	file := call(t, editor, "upload_asset", uploadArgs{uploadMeta: uploadMeta{change: change{Key: "file"}, Path: "Shared/book.pdf"}, Data: base64.StdEncoding.EncodeToString(data)}, "")
	text, at := "", any(0)
	for at != nil {
		out := call(t, editor, "read_asset", fields{"id": file["id"], "offset": at}, "")
		text += out["text"].(string)
		at = out["nextOffset"]
	}
	if !strings.HasSuffix(text, "[Page 61]\nThe end") || len(text) < 2*len(data) {
		t.Errorf("a file of %d bytes gave %d: …%q", len(data), len(text), text[len(text)-40:])
	}
	call(t, editor, "read_asset", fields{"id": file["id"], "offset": len(text) + 1}, "invalid_offset")
}

func TestAFileGoesBelowTheTextThatIsNamed(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	note := call(t, editor, "create_note", fields{"path": "Shared/Steps.md", "text": "First.\n\nSecond.", "idempotencyKey": "note"}, "")
	file := call(t, editor, "upload_asset", uploadArgs{uploadMeta: uploadMeta{change: change{Key: "file"}, Path: "Shared/a.zip"}, Data: "UEs="}, "")
	call(t, editor, "attach_file", fields{"id": note["id"], "expectedRevision": note["revision"], "fileId": file["id"], "after": "First.\n", "idempotencyKey": "link"}, "")
	if text := call(t, editor, "read", fields{"id": note["id"]}, "")["text"]; text != "First.\n\n[a.zip](a.zip)\n\nSecond." {
		t.Errorf("%q", text)
	}
}
