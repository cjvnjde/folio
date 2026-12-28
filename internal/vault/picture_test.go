package vault

import (
	"bytes"
	"image"
	"image/png"
	"testing"
)

func pictureOf(t *testing.T, width, height int) string {
	t.Helper()
	var file bytes.Buffer
	if err := png.Encode(&file, image.NewGray(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return file.String()
}

func TestPicturesHaveTheirSize(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	check := func(id string, width, height int) {
		t.Helper()
		e, ok := s.Lookup(id)
		if !ok || e.Width != width || e.Height != height {
			t.Errorf("%s: got %d × %d (found: %v), want %d × %d", id, e.Width, e.Height, ok, width, height)
		}
	}
	attach(t, s, "photo", "Photo.png", pictureOf(t, 30, 20))
	attach(t, s, "broken", "Broken.png", "no picture")
	attach(t, s, "other", "Other.txt", pictureOf(t, 5, 6))
	check("photo", 30, 20)
	check("broken", 0, 0)
	check("other", 0, 0)

	version := func(id, data string, rev int64) {
		o := op(id, OpKindAsset, "A", 8+int(rev), rev)
		o.Data = []byte(data)
		apply(t, s, o)
	}
	version("photo", pictureOf(t, 40, 10), 1)
	check("photo", 40, 10)
	version("photo", "no picture any more", 2)
	check("photo", 0, 0)

	// A new name can make a picture of a file.
	o := op("other", OpKindMove, "A", 12, 1)
	o.Path = "Other.png"
	apply(t, s, o)
	check("other", 5, 6)

	back := op("photo", OpKindRestore, "A", 13, 3)
	back.RestoreRevision = 1
	apply(t, s, back)
	check("photo", 30, 20)
	apply(t, s, op("photo", OpKindTrash, "A", 14, 4))
	check("photo", 30, 20)

	importFile(t, s, dir, "Found.png", pictureOf(t, 7, 9))
	for _, h := range s.items {
		if h.Path == "Found.png" && (h.Width != 7 || h.Height != 9) {
			t.Errorf("a file found on the disk: %d × %d", h.Width, h.Height)
		}
	}
}

// Folio did not store the sizes at first.
func TestOlderPicturesGetTheirSize(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	attach(t, s, "photo", "Photo.png", pictureOf(t, 30, 20))
	if _, err := s.db.Exec(`UPDATE vault_revisions SET head=CAST(json_remove(CAST(head AS TEXT),'$.width','$.height') AS BLOB)`); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if e, _ := testStore(t, dir).Lookup("photo"); e.Width != 30 || e.Height != 20 {
		t.Errorf("got %d × %d", e.Width, e.Height)
	}
}
