package bridge

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	imagepkg "image"
	"image/png"
	"math/rand/v2"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestOutlineKeepsMarkdownAndUTF16Offsets(t *testing.T) {
	localWorkspace(t)
	client := localClient(t, "editor")
	const body = "😀\r\n\r\n## A **B** ##\r\n\r\nÜberblick\r\n---------\r\n\r\n" +
		"~~~md\n# example\n~~~\n"
	note := call(t, client, "create_note", createArgs{change{0, "outline"}, "Shared/outline.md", body}, "")
	rows := call(t, client, "outline", noteArgs{note["id"].(string)}, "")["headings"].([]any)
	if len(rows) != 2 {
		t.Fatal(rows)
	}
	for i, want := range []struct {
		text string
		from json.Number
	}{{"A **B**", "9"}, {"Überblick", "23"}} {
		h := rows[i].(map[string]any)
		if h["text"] != want.text || h["level"] != json.Number("2") || h["from"] != want.from {
			t.Fatal(h)
		}
	}
}

func TestAttachmentRoundTrip(t *testing.T) {
	_, entries := localWorkspace(t)
	editor := localClient(t, "editor")
	note := entries["Shared/ref.md"]
	folder := call(t, editor, "create_folder", map[string]any{"path": "Shared/files", "expectedRevision": 0, "idempotencyKey": "mkdir"}, "")
	raw := []byte("PK\x03\x04\x00\xffarchive")
	args := uploadArgs{uploadMeta: uploadMeta{change: change{Key: "upload"}, pathArgs: pathArgs{Path: "Shared/files/A (1).zip"}, Total: int64(len(raw)), SHA: checksum(raw)}, Data: base64.StdEncoding.EncodeToString(raw[:4])}
	call(t, localClient(t, "reader"), "upload_asset", args, "insufficient_scope")
	for range 2 {
		out := call(t, editor, "upload_asset", args, "")
		if out["nextOffset"] != json.Number("4") {
			t.Fatal(out)
		}
	}
	call(t, editor, "lookup", args.pathArgs, "not_found")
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
	if hits := call(t, editor, "search", searchArgs{Query: "(1).zip"}, "")["hits"].([]any); len(hits) != 1 {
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
	read := func() string { return call(t, editor, "read", noteArgs{note.ID}, "")["text"].(string) }
	if text := read(); !strings.HasSuffix(text, "\n\n[A (1).zip](files/A%20%281%29.zip)") || strings.Count(text, ".zip]") != 1 {
		t.Fatal(text)
	}
	call(t, editor, "move_entry", map[string]any{"id": file["id"], "expectedRevision": file["revision"], "path": "Shared/files/new.zip", "idempotencyKey": "rename"}, "")
	if text := read(); !strings.Contains(text, "(files/new.zip)") {
		t.Fatal(text)
	}
	trash := map[string]any{"id": folder["id"], "expectedRevision": folder["revision"], "idempotencyKey": "trash"}
	call(t, editor, "trash", trash, "mutation_rejected")
	trash["recursive"] = true
	gone := call(t, editor, "trash", trash, "")
	call(t, editor, "lookup", pathArgs{"Shared/files/new.zip"}, "not_found")
	call(t, editor, "restore", map[string]any{"id": gone["id"], "expectedRevision": gone["revision"], "idempotencyKey": "restore"}, "")
	restored := call(t, editor, "lookup", pathArgs{"Shared/files/new.zip"}, "")["entry"].(map[string]any)
	if restored["id"] != file["id"] {
		t.Fatal(restored)
	}
}

func TestUploadValidationAndReplacement(t *testing.T) {
	localWorkspace(t)
	editor := localClient(t, "editor")
	args := uploadArgs{uploadMeta: uploadMeta{change: change{Key: "upload"}, pathArgs: pathArgs{"Shared/export.zip"}}, Data: "YWJj"}
	args.Total = 65 << 20
	call(t, editor, "upload_asset", args, "upload_too_large")
	args.Total = -1
	call(t, editor, "upload_asset", args, "invalid_offset")
	args.Total = 6
	args.SHA = checksum([]byte("abcdef"))
	args.Offset = 3
	call(t, editor, "upload_asset", args, "invalid_offset")
	args.Offset = 0
	call(t, editor, "upload_asset", args, "")
	args.Offset = 3
	call(t, editor, "upload_asset", args, "invalid_checksum")
	call(t, editor, "lookup", args.pathArgs, "not_found")
	args.Total, args.Offset, args.SHA = 0, 0, ""
	file := call(t, editor, "upload_asset", args, "")
	args.ID = file["id"].(string)
	args.Data = "ZGVm"
	args.Key, args.Expected = "replace", 1
	call(t, editor, "upload_asset", args, "")
	args.Key = "another"
	call(t, editor, "upload_asset", args, "stale_revision")
	if data := call(t, editor, "read_asset", noteArgs{args.ID}, "")["dataBase64"]; data != args.Data {
		t.Fatal(data)
	}
}

func TestUploadedMarkdownBecomesANote(t *testing.T) {
	localWorkspace(t)
	client := localClient(t, "editor")
	const text = "🌱\r\nPage\n"
	args := uploadArgs{uploadMeta: uploadMeta{change: change{Key: "uploaded-note"}, pathArgs: pathArgs{"Shared/guide.md"}}, Data: base64.StdEncoding.EncodeToString([]byte(text))}
	note := call(t, client, "upload_asset", args, "")
	if doc := call(t, client, "read", noteArgs{note["id"].(string)}, ""); doc["text"] != text {
		t.Fatal(doc)
	}
	args.Key = "replace-note"
	args.ID = note["id"].(string)
	args.Expected = 1
	call(t, client, "upload_asset", args, "invalid_destination")
}

func TestLookupFollowsCopiedLinks(t *testing.T) {
	store, _ := localWorkspace(t)
	reader := localClient(t, "reader")
	create := func(id, path string) {
		t.Helper()
		if _, err := store.Apply(vault.Operation{OpID: path, DeviceID: "test", EntityID: id, Kind: "create", FileKind: "note", Path: path, EditedAt: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	const id = "f57b28b8-61b5-42f3-bf0f-48a11f32b172"
	create(id, "Shared/Launch plan.md")
	create("f57b28b861b542f3bf0f48a11f32b173", "Shared2/Private.md")
	for _, link := range []string{
		"https://notes.example/n/launch-plan-4fz7ua#comment-passage",
		"/n/older-name-4fz7ua",
		"https://notes.example/n/" + id,
	} {
		if entry := call(t, reader, "lookup", pathArgs{link}, "")["entry"].(map[string]any); entry["id"] != id {
			t.Errorf("%s found %v", link, entry)
		}
	}
	call(t, reader, "lookup", pathArgs{"/n/private-4fz7ub"}, "not_found")
	call(t, reader, "lookup", pathArgs{"/n/launch-plan"}, "not_found")
	// This ID has the same short code.
	create("f57b28b861b542f3bf0f48a1a0f1c172", "Shared/Other.md")
	call(t, reader, "lookup", pathArgs{"/n/launch-plan-4fz7ua"}, "not_found")
	call(t, reader, "lookup", pathArgs{"/n/launch-plan-e4fz7ua"}, "")
}

func TestMoveAndHistoryStayScoped(t *testing.T) {
	store, entries := localWorkspace(t)
	editor := localClient(t, "editor")
	operator := localClient(t, "operator")
	note := entries["Shared/note.md"]
	hidden := entries["Shared2/hidden.md"]
	_, cursor := store.Tree()
	move := map[string]any{"id": note.ID, "expectedRevision": note.Revision, "idempotencyKey": "move", "path": "Shared/moved.md"}
	// Repairing the link from Shared2/hidden.md would exceed the folder grant.
	call(t, editor, "move_entry", move, "mutation_rejected")
	if _, next := store.Tree(); next != cursor {
		t.Fatal("partial move")
	}
	call(t, editor, "lookup", pathArgs{note.Path}, "")
	call(t, editor, "history", noteArgs{hidden.ID}, "not_found")
	move["id"], move["expectedRevision"] = hidden.ID, hidden.Revision
	moved := call(t, operator, "move_entry", move, "")
	versions := call(t, editor, "history", noteArgs{hidden.ID}, "")
	raw, _ := json.Marshal(versions)
	if strings.Contains(string(raw), "Shared2") || len(versions["versions"].([]any)) != 1 {
		t.Fatalf("out of grant history: %s", raw)
	}
	call(t, editor, "restore_version", map[string]any{"id": hidden.ID, "expectedRevision": moved["revision"], "revision": hidden.Revision, "idempotencyKey": "old"}, "not_found")
}

func TestDestructiveToolsNeedSeparateGrants(t *testing.T) {
	_, entries := localWorkspace(t)
	editor := localClient(t, "editor")
	operator := localClient(t, "operator")
	note := entries["Shared/ref.md"]
	call(t, editor, "git_sync", syncArgs{}, "insufficient_scope")
	call(t, operator, "git_status", struct{}{}, "git_unavailable")
	call(t, editor, "clear_trash", purgeArgs{Confirm: true, Cursor: 1}, "insufficient_scope")
	cursor := func() int64 {
		c, err := call(t, operator, "list_trash", listArgs{}, "")["cursor"].(json.Number).Int64()
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	before := cursor()
	call(t, editor, "trash", entryChange{change{note.Revision, "trash"}, noteArgs{note.ID}}, "")
	call(t, operator, "clear_trash", purgeArgs{Confirm: true, Cursor: before}, "stale_cursor")
	call(t, operator, "clear_trash", purgeArgs{Cursor: cursor()}, "confirmation_required")
	if out := call(t, operator, "list_trash", listArgs{}, ""); len(out["entries"].([]any)) != 1 {
		t.Fatal(out)
	}
	call(t, operator, "clear_trash", purgeArgs{Confirm: true, Cursor: cursor()}, "")
	if out := call(t, operator, "list_trash", listArgs{}, ""); len(out["entries"].([]any)) != 0 {
		t.Fatal(out)
	}
}

func TestThreadOnRepeatedText(t *testing.T) {
	localWorkspace(t)
	client := localClient(t, "operator")
	note := call(t, client, "create_note", map[string]any{"path": "Repeated.md", "text": "🌱x\r\nx", "expectedRevision": 0, "idempotencyKey": "create"}, "")
	args := map[string]any{"id": note["id"], "quote": "x", "text": "Which?", "expectedRevision": note["revision"], "idempotencyKey": "comment"}
	call(t, client, "create_thread", args, "text_mismatch")
	args["from"] = 1
	call(t, client, "create_thread", args, "text_mismatch")
	args["from"] = 5
	thread := call(t, client, "create_thread", args, "")
	threads := call(t, client, "list_threads", map[string]any{"id": note["id"]}, "")["threads"].([]any)
	if len(threads) != 1 || threads[0].(map[string]any)["from"] != json.Number("5") {
		t.Fatal(threads)
	}
	for _, method := range []string{"resolve", "reopen", "reanchor_thread", "delete_thread"} {
		a := map[string]any{"id": note["id"], "threadId": thread["threadId"], "expectedRevision": thread["revision"], "idempotencyKey": method}
		if method == "reanchor_thread" {
			a["quote"] = "🌱"
		}
		thread["revision"] = call(t, client, method, a, "")["revision"]
	}
}

func TestReadAssetShowsImages(t *testing.T) {
	localWorkspace(t)
	client := localClient(t, "editor")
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
