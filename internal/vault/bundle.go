package vault

import (
	"archive/zip"
	"io"
	"maps"
	"os"
	"strings"
)

// Bundle is a note with the files and notes that it refers to, as they were at
// one moment.
type Bundle struct {
	Note  Entry
	items []*item // the note first
	blobs *os.Root
}

// Bundle collects a note, the notes it links to and the files of all of them.
// It doesn't follow the links of a linked note to further notes: that could
// bring along most of the vault.
func (s *Store) Bundle(id string) (*Bundle, error) {
	// Published heads never change, so writers don't wait while links are read.
	s.mu.RLock()
	heads, index := maps.Clone(s.items), s.index.links
	s.mu.RUnlock()
	note := heads[id]
	if note == nil || note.Deleted || note.Kind != KindNote {
		return nil, ErrNotFound
	}
	b := &Bundle{Note: note.Entry, items: []*item{note}, blobs: s.blobs}
	added := map[string]bool{id: true}
	add := func(from *item, notes bool) {
		for _, id := range index.Files(from.Text, from.Path) {
			if h := heads[id]; !added[id] && (notes || h.Kind != KindNote) {
				added[id] = true
				b.items = append(b.items, h)
			}
		}
	}
	add(note, true)
	for _, linked := range b.items[1:] {
		add(linked, false)
	}
	return b, nil
}

// Zip writes the files as an archive. They keep their paths in the vault, so
// the links between them still work.
func (b *Bundle) Zip(w io.Writer) error {
	archive := zip.NewWriter(w)
	for _, h := range b.items {
		header := &zip.FileHeader{Name: h.Path, Method: zip.Deflate, Modified: h.UpdatedAt}
		// Without a mode the entry counts as made by MS-DOS, and unzip garbles
		// every name that isn't ASCII.
		header.SetMode(0o644)
		file, err := archive.CreateHeader(header)
		if err != nil {
			return err
		}
		if err := b.copy(file, h); err != nil {
			return err
		}
	}
	return archive.Close()
}

func (b *Bundle) copy(w io.Writer, h *item) error {
	if h.Kind == KindNote {
		_, err := io.Copy(w, strings.NewReader(h.Text))
		return err
	}
	content, err := b.blobs.Open(h.Hash)
	if err != nil {
		return err
	}
	defer content.Close()
	_, err = io.Copy(w, content)
	return err
}
