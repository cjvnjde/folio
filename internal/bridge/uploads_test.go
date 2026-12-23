package bridge

import (
	"encoding/base64"
	"testing"
)

func TestUploadValidationAndReplacement(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	args := uploadArgs{uploadMeta: uploadMeta{change: change{Key: "upload"}, pathArgs: pathArgs{"Shared/export.zip"}}, Data: "YWJj"}
	args.Total = 65 << 20
	call(t, editor, "upload_asset", args, "upload_too_large")
	args.Total = -1
	call(t, editor, "upload_asset", args, "invalid_offset")
	args.Total = 6
	args.SHA = digest([]byte("abcdef"))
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
	w := newWorkspace(t)
	client := w.client(t, "editor")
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

func TestDuplicateFile(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	note := w.entries["Shared/ref.md"]
	file := call(t, editor, "upload_asset", uploadArgs{uploadMeta: uploadMeta{change: change{Key: "file"}, pathArgs: pathArgs{"Shared/a.zip"}}, Data: "UEsDBA=="}, "")
	copyOf := func(key, id string, revision int64, path string) copyArgs {
		return copyArgs{folderArgs{change{0, key}, pathArgs{path}}, id, revision}
	}

	copied := call(t, editor, "duplicate_file", copyOf("note", note.ID, note.Revision, "Shared/copy.md"), "")
	if doc := call(t, editor, "read", noteArgs{copied["id"].(string)}, ""); copied["id"] == note.ID || doc["text"] != "see [note](note.md)" {
		t.Fatal(doc)
	}
	args := copyOf("zip", file["id"].(string), 1, "Shared/b.zip")
	copied = call(t, editor, "duplicate_file", args, "")
	if data := call(t, editor, "read_asset", noteArgs{copied["id"].(string)}, "")["dataBase64"]; data != "UEsDBA==" {
		t.Fatal(data)
	}
	if again := call(t, editor, "duplicate_file", args, ""); again["id"] != copied["id"] {
		t.Fatal("a retry made another copy")
	}

	hidden := w.entries["Shared2/hidden.md"]
	call(t, editor, "duplicate_file", copyOf("hidden", hidden.ID, hidden.Revision, "Shared/hidden.md"), "not_found")
	call(t, editor, "duplicate_file", copyOf("outside", note.ID, note.Revision, "Shared2/copy.md"), "invalid_destination")
	call(t, editor, "duplicate_file", copyOf("old", note.ID, note.Revision+1, "Shared/old.md"), "stale_revision")
	call(t, editor, "duplicate_file", copyOf("taken", note.ID, note.Revision, "Shared/note.md"), "mutation_rejected")
	// Copying needs both scopes. "unrestricted" may write but not read.
	if out := call(t, w.client(t, "unrestricted"), "duplicate_file", copyOf("blind", note.ID, note.Revision, "copy.md"), "insufficient_scope"); out["requiredScope"] != "read" {
		t.Fatal(out)
	}
}
