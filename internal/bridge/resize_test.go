package bridge

import (
	"testing"
)

func TestAgentsResizeBlocks(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	text := "# Trip\n\n![[photo.png]]\n\n| City | Temp |\n| --- | --- |\n| Rome | 22 |\n"
	note := call(t, editor, "create_note", changing(0, "note", fields{"path": "Shared/trip.md", "text": text}), "")
	id, revision := note["id"].(string), note["revision"]

	out := call(t, editor, "resize_block", changing(revision, "pic-w", fields{
		"id": id, "expectedText": "![[photo.png]]", "width": 360,
	}), "")
	if out["revision"] != revision {
		t.Fatalf("revision changed: %v", out)
	}
	sizes, err := w.store.EntrySizes(id)
	if err != nil || len(sizes) != 1 || sizes[0].Size.Width != 360 || sizes[0].Place.Kind != "embed" {
		t.Fatalf("sizes = %+v err = %v", sizes, err)
	}

	// Table columns resize.
	call(t, editor, "resize_block", changing(revision, "tbl", fields{
		"id": id, "expectedText": "| City | Temp |", "columnWidths": []int{200, 140},
	}), "")
	sizes, err = w.store.EntrySizes(id)
	if err != nil || len(sizes) != 2 {
		t.Fatalf("sizes = %+v err = %v", sizes, err)
	}

	// Resetting picture removes its size.
	call(t, editor, "resize_block", changing(revision, "pic-reset", fields{
		"id": id, "expectedText": "![[photo.png]]", "reset": true,
	}), "")
	sizes, err = w.store.EntrySizes(id)
	if err != nil || len(sizes) != 1 || sizes[0].Place.Kind != "table" {
		t.Fatalf("after reset sizes = %+v err = %v", sizes, err)
	}

	// Invalid target or scope.
	call(t, editor, "resize_block", changing(revision, "plain", fields{
		"id": id, "expectedText": "# Trip", "width": 300,
	}), "invalid_arguments")
	call(t, w.client(t, "reader"), "resize_block", changing(revision, "reader", fields{
		"id": id, "expectedText": "![[photo.png]]", "width": 300,
	}), "insufficient_scope")

	// Markdown text stays unchanged.
	if doc, err := w.store.Read(id); err != nil || doc.Text != text {
		t.Errorf("text changed: %q %v", doc.Text, err)
	}
}
