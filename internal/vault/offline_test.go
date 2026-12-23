package vault

import "testing"

// The browser uploads a pasted image as assets/image.png. After a rename the
// name is free again, and the next image takes it.
func TestLinkToANewUploadIgnoresAnEarlierOneWithTheSameName(t *testing.T) {
	for _, kind := range []OpKind{OpKindCreate, OpKindEdit} {
		t.Run(string(kind), func(t *testing.T) {
			s := testStore(t, t.TempDir())
			note := op("n", kind, "A", 12, 0)
			note.Path, note.Text = "n.md", "![](assets/image.png)"
			if kind == OpKindEdit {
				note.BaseRevision = create(t, s, "n", "n.md", "").Revision
			}
			upload := op("first", "asset", "A", 9, 0)
			upload.Path, upload.Data = "assets/image.png", []byte("first")
			apply(t, s, upload)
			rename := op("first", "move", "A", 10, 1)
			rename.Path = "assets/diagram.png"
			apply(t, s, rename)
			upload = op("second", "asset", "A", 11, 0)
			upload.Path, upload.Data = "assets/image.png", []byte("second")
			apply(t, s, upload)

			if saved := apply(t, s, note); saved.Text != note.Text {
				t.Fatalf("the image became %q", saved.Text)
			}
		})
	}
}
