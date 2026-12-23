package vault

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"maps"
	"testing"
)

func attach(t *testing.T, s *Store, id, p, data string) {
	t.Helper()
	o := op(id, OpKindAsset, "A", 7, 0)
	o.Path = p
	o.Data = []byte(data)
	apply(t, s, o)
}

// unpack returns the content of an archive by path.
func unpack(t *testing.T, data []byte) map[string]string {
	t.Helper()
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{}
	for _, f := range archive.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		content, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		if _, twice := files[f.Name]; twice || f.Modified.Year() != 2025 {
			t.Errorf("%s: twice %v, modified %v", f.Name, twice, f.Modified)
		}
		const unix = 3 // unzip reads other names than ASCII only from such an entry
		if f.CreatorVersion>>8 != unix || f.Mode() != 0o644 {
			t.Errorf("%s: made by system %d with mode %v", f.Name, f.CreatorVersion>>8, f.Mode())
		}
		files[f.Name] = string(content)
	}
	return files
}

func TestBundleHasFilesAndLinkedNotes(t *testing.T) {
	s := testStore(t, t.TempDir())
	attach(t, s, "clip", "Trips/assets/Clip.mp4", "video")
	attach(t, s, "map", "assets/Карта 🗺.svg", "<svg/>")
	attach(t, s, "other", "assets/Other.png", "not in any of them")
	attach(t, s, "gone", "assets/Gone.png", "in the trash")
	want := map[string]string{
		"Trips/Lisbon.md":       "\ufeff![](assets/Clip.mp4)\r\n[[Packing]] [[Lisbon]] ![[Gone.png]]\r\n",
		"Packing.md":            "<img src=\"assets/Карта 🗺.svg\"> [[Lisbon]] [[Far]] ![[Clip.mp4]]",
		"Trips/assets/Clip.mp4": "video",
		"assets/Карта 🗺.svg":    "<svg/>",
	}
	create(t, s, "far", "Far.md", "![[Other.png]]")
	create(t, s, "packing", "Packing.md", want["Packing.md"])
	create(t, s, "lisbon", "Trips/Lisbon.md", want["Trips/Lisbon.md"])
	apply(t, s, op("gone", OpKindTrash, "A", 8, 1))

	bundle, err := s.Bundle("lisbon")
	if err != nil {
		t.Fatal(err)
	}
	// It stays as it was when it was asked for.
	apply(t, s, op("packing", OpKindTrash, "A", 9, 1))
	var archive bytes.Buffer
	if err := bundle.Zip(&archive); err != nil {
		t.Fatal(err)
	}
	if got := unpack(t, archive.Bytes()); !maps.Equal(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}

	for _, id := range []string{"packing", "clip", "unknown"} {
		if _, err := s.Bundle(id); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: %v", id, err)
		}
	}
}

func TestBundleWithAMissingFileFails(t *testing.T) {
	s := testStore(t, t.TempDir())
	attach(t, s, "photo", "Photo.png", "photo")
	create(t, s, "note", "Note.md", "![[Photo.png]]")
	bundle, err := s.Bundle("note")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.blobs.Remove(s.items["photo"].Hash); err != nil {
		t.Fatal(err)
	}
	if err := bundle.Zip(io.Discard); err == nil {
		t.Fatal("made an archive without the photo")
	}
}
