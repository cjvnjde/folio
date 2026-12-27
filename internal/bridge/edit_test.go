package bridge

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWriteNoteReplacesTheWholeText(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	note := w.entries["Shared/note.md"]
	const text = "\ufeff---\r\ntitle: x\r\n---\r\n\ttab \r\n"
	args := changing(note.Revision, "write", fields{"id": note.ID, "text": text})
	call(t, editor, "write_note", args, "")
	if doc := call(t, editor, "read", fields{"id": note.ID}, ""); doc["text"] != text {
		t.Fatalf("changed the bytes: %q", doc["text"])
	}
	args["idempotencyKey"], args["text"] = "late", "must not overwrite"
	call(t, editor, "write_note", args, "stale_revision")
	args["expectedRevision"] = 0
	call(t, editor, "write_note", args, "invalid_revision")
	call(t, w.client(t, "reader"), "write_note", args, "insufficient_scope")
	// Only a note has text.
	file := call(t, editor, "upload_asset", uploadArgs{uploadMeta: uploadMeta{change: change{Key: "file"}, Path: "Shared/a.zip"}, Data: "UEsDBA=="}, "")
	call(t, editor, "write_note", changing(1, "zip", fields{"id": file["id"], "text": "text"}), "not_found")
}

func TestMoveAndHistoryStayScoped(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	operator := w.client(t, "operator")
	note := w.entries["Shared/note.md"]
	hidden := w.entries["Shared2/hidden.md"]
	_, cursor := w.store.Tree()
	move := map[string]any{"id": note.ID, "expectedRevision": note.Revision, "idempotencyKey": "move", "path": "Shared/moved.md"}
	// Repairing the link from Shared2/hidden.md would exceed the folder grant.
	if out := call(t, editor, "move_entry", move, "mutation_rejected"); !strings.Contains(out["message"].(string), "Notes outside of your folder") {
		t.Error(out)
	}
	if _, next := w.store.Tree(); next != cursor {
		t.Fatal("partial move")
	}
	call(t, editor, "lookup", fields{"path": note.Path}, "")
	call(t, editor, "history", fields{"id": hidden.ID}, "not_found")
	move["id"], move["expectedRevision"] = hidden.ID, hidden.Revision
	moved := call(t, operator, "move_entry", move, "")
	versions := call(t, editor, "history", fields{"id": hidden.ID}, "")
	raw, _ := json.Marshal(versions)
	if strings.Contains(string(raw), "Shared2") || len(versions["versions"].([]any)) != 1 {
		t.Fatalf("out of grant history: %s", raw)
	}
	call(t, editor, "restore_version", map[string]any{"id": hidden.ID, "expectedRevision": moved["revision"], "revision": hidden.Revision, "idempotencyKey": "old"}, "not_found")
}

func TestDestructiveToolsNeedSeparateGrants(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	operator := w.client(t, "operator")
	note := w.entries["Shared/ref.md"]
	call(t, editor, "git_sync", syncArgs{}, "insufficient_scope")
	call(t, editor, "clear_trash", purgeArgs{Confirm: true, Cursor: 1}, "insufficient_scope")
	cursor := func() int64 {
		c, err := call(t, operator, "list_trash", fields{}, "")["cursor"].(json.Number).Int64()
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	before := cursor()
	call(t, editor, "trash", changing(note.Revision, "trash", fields{"id": note.ID}), "")
	call(t, operator, "clear_trash", purgeArgs{Confirm: true, Cursor: before}, "stale_cursor")
	call(t, operator, "clear_trash", purgeArgs{Cursor: cursor()}, "confirmation_required")
	if out := call(t, operator, "list_trash", fields{}, ""); len(out["entries"].([]any)) != 1 {
		t.Fatal(out)
	}
	call(t, operator, "clear_trash", purgeArgs{Confirm: true, Cursor: cursor()}, "")
	if out := call(t, operator, "list_trash", fields{}, ""); len(out["entries"].([]any)) != 0 {
		t.Fatal(out)
	}
}
