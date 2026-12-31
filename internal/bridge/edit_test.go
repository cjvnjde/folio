package bridge

import (
	"encoding/json"
	"fmt"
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

func TestEditOfANoteFromWindows(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	note := call(t, editor, "create_note", changing(0, "new", fields{"path": "Shared/win.md", "text": "# Trip\r\n\r\none\r\ntwo\r\nthree\r\n"}), "")
	changed := call(t, editor, "patch_note", changing(note["revision"], "patch", fields{"id": note["id"], "edits": []any{
		fields{"expectedText": "one\ntwo", "replacement": "1\n2"}, fields{"expectedText": "three", "replacement": "3\n4"},
	}}), "")
	if doc := call(t, editor, "read", fields{"id": note["id"]}, ""); doc["text"] != "# Trip\r\n\r\n1\r\n2\r\n3\r\n4\r\n" {
		t.Errorf("%q", doc["text"])
	}
	call(t, w.client(t, "operator"), "create_thread", changing(changed["revision"], "thread", fields{"id": note["id"], "quote": "1\n2", "text": "Why?"}), "")
}

func TestWhyAPathCannotBeUsed(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	ref := w.entries["Shared/ref.md"]
	for i, tc := range []struct {
		tool string
		args fields
		code string
		says string
	}{
		{"create_note", fields{"path": "Shared/note.md", "text": ""}, "exists", "Shared/note.md"},
		{"create_note", fields{"path": "Shared/note.md/in.md", "text": ""}, "invalid_destination", "Shared/note.md is not a folder"},
		{"create_note", fields{"path": "Shared/note.txt", "text": ""}, "invalid_destination", "ends in .md"},
		{"create_folder", fields{"path": "Shared/note.md"}, "exists", "Shared/note.md"},
		{"move_entry", fields{"id": ref.ID, "path": "Shared/Porto"}, "invalid_destination", "ends in .md"},
		{"duplicate_file", fields{"sourceId": ref.ID, "path": "Shared/Porto.txt"}, "invalid_destination", "ends in .md"},
		{"upload_asset", fields{"path": "Shared/note.md", "dataBase64": "YQ=="}, "exists", "Shared/note.md"},
		{"upload_asset", fields{"path": "Shared/old.md", "dataBase64": "6fw="}, "invalid_text", "UTF-8"},
	} {
		revision := int64(0)
		if tc.tool == "move_entry" {
			revision = ref.Revision
		}
		out := call(t, editor, tc.tool, changing(revision, fmt.Sprint(i), tc.args), tc.code)
		if !strings.Contains(out["message"].(string), tc.says) {
			t.Errorf("%s %v: %v", tc.tool, tc.args, out)
		}
	}
	folder := call(t, editor, "create_folder", changing(0, "folder", fields{"path": "Shared/Trips"}), "")
	call(t, editor, "move_entry", changing(folder["revision"], "inside", fields{"id": folder["id"], "path": "Shared/Trips/In"}), "invalid_destination")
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
	// Repeating it later would not help either.
	call(t, editor, "trash", changing(note.Revision, "trash", fields{"id": note.ID}), "not_found")
}

func TestMCPAnchoredReadAndPatch(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	const initial = "# Notes\r\n\r\n## Table\r\n\r\n| A | — |\r\n| B | — |\r\n| C | — |\r\n"
	note := call(t, editor, "create_note", changing(0, "mk", fields{"path": "Shared/table.md", "text": initial}), "")
	id := note["id"].(string)

	// Outline reports 1-based line and endLine.
	rows := call(t, editor, "outline", fields{"id": id}, "")["headings"].([]any)
	if len(rows) != 2 {
		t.Fatalf("unexpected outline: %+v", rows)
	}
	tableH := rows[1].(map[string]any)
	if tableH["line"] != json.Number("3") || tableH["endLine"] != json.Number("7") {
		t.Fatalf("unexpected outline line range: %+v", tableH)
	}

	// Read lines 5..7 with line#hash| anchors.
	got := call(t, editor, "read", fields{"id": id, "fromLine": 5, "toLine": 7, "lines": true}, "")
	anchored := got["text"].(string)
	rawLines := strings.Split(strings.TrimSuffix(anchored, "\r\n"), "\r\n")
	if len(rawLines) != 3 {
		t.Fatalf("expected 3 anchored lines, got %q", anchored)
	}
	anchorOf := func(l string) string { a, _, _ := strings.Cut(l, "|"); return a }
	a5, a6, a7 := anchorOf(rawLines[0]), anchorOf(rawLines[1]), anchorOf(rawLines[2])

	// Replace line 6 and insert after line 7 atomically via MCP.
	updated := call(t, editor, "patch_note", changing(note["revision"], "anchor-patch", fields{
		"id": id,
		"edits": []any{
			fields{"start": a6, "replacement": "| B | 0.95 |"},
			fields{"after": a7, "replacement": "| D | 0.99 |"},
		},
	}), "")

	// Default read (lines omitted) still returns exact raw bytes with CRLF preserved.
	doc := call(t, editor, "read", fields{"id": id}, "")
	want := "# Notes\r\n\r\n## Table\r\n\r\n| A | — |\r\n| B | 0.95 |\r\n| C | — |\r\n| D | 0.99 |\r\n"
	if doc["text"] != want {
		t.Fatalf("got %q, want %q", doc["text"], want)
	}

	// Delete lines 5..6 using start+end anchors.
	call(t, editor, "patch_note", changing(updated["revision"], "anchor-del", fields{
		"id": id,
		"edits": []any{
			fields{"start": a5, "end": "6#" + strings.Split(call(t, editor, "read", fields{"id": id, "fromLine": 6, "toLine": 6, "lines": true}, "")["text"].(string), "|")[0][2:], "replacement": ""},
		},
	}), "")
	doc = call(t, editor, "read", fields{"id": id}, "")
	if doc["text"] != "# Notes\r\n\r\n## Table\r\n\r\n| C | — |\r\n| D | 0.99 |\r\n" {
		t.Fatalf("delete via start/end gave %q", doc["text"])
	}
}
