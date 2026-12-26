package bridge

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestIconsOfNotesInAFolder(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	var file bytes.Buffer
	if err := png.Encode(&file, image.NewNRGBA(image.Rect(0, 0, 300, 300))); err != nil {
		t.Fatal(err)
	}
	upload := uploadArgs{uploadMeta: uploadMeta{change: change{Key: "file"}, Path: "Shared/logo.png"}, Data: base64.StdEncoding.EncodeToString(file.Bytes())}
	call(t, editor, "upload_asset", upload, "")

	note := w.entries["Shared/ref.md"]
	args := changing(note.Revision, "picture", fields{"id": note.ID, "image": "Shared/logo.png"})
	done := call(t, editor, "set_icon", args, "")
	if again := call(t, editor, "set_icon", args, ""); done["id"] != note.ID || again["revision"] != done["revision"] {
		t.Fatal(done, again)
	}
	at := func(path string) vault.Entry {
		tree, _ := w.store.Tree()
		for _, e := range tree {
			if !e.Deleted && e.Path == path {
				return e
			}
		}
		return vault.Entry{}
	}
	// The picture is outside of the folder, but it belongs to the note.
	picture := vault.IconPath(note.ID)
	if at(picture).ID == "" {
		t.Fatal("no picture")
	}
	call(t, editor, "lookup", fields{"path": picture}, "not_found")
	call(t, editor, "set_icon", args, "")

	call(t, editor, "set_icon", changing(note.Revision, "late", fields{"id": note.ID, "emoji": "🌊"}), "stale_revision")
	call(t, editor, "set_icon", changing(done["revision"], "emoji", fields{"id": note.ID, "emoji": "🌊"}), "")
	if at(picture).ID != "" || at("Shared/🌊 ref.md").ID != note.ID {
		t.Fatal("the picture stands before the emoji")
	}

	// A new name would change a link in a note that the agent can't see.
	linked, hidden := w.entries["Shared/note.md"], w.entries["Shared2/hidden.md"]
	call(t, editor, "set_icon", changing(linked.Revision, "linked", fields{"id": linked.ID, "emoji": "🌊"}), "mutation_rejected")
	call(t, editor, "set_icon", changing(hidden.Revision, "hidden", fields{"id": hidden.ID, "emoji": "🌊"}), "not_found")
	call(t, w.client(t, "reader"), "set_icon", args, "insufficient_scope")
	if doc, err := w.store.Read(hidden.ID); err != nil || !strings.Contains(doc.Text, "(../Shared/note.md)") {
		t.Fatal(doc.Text, err)
	}
}
