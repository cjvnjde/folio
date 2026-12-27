package vault

import (
	"database/sql"
	"encoding/json/v2"
	"maps"
	"path"
	"slices"
	"strings"

	"folio/internal/links"
	"folio/internal/offset"
)

// How large the owner made the blocks of notes is in the table folio_sizes, which belongs to
// internal/server/sizes.go. A picture there goes by its name, so its sizes have to change
// together with the links to it, also in notes that no device has open.

// size is one that a note has, with the place of its block as this change leaves it.
type size struct {
	id, was string
	place   BlockPlace
}

// sizeMove is the new place of a block. Nothing happens if a device sent another one
// since Was.
type sizeMove struct{ Entry, ID, Was, Place string }

// OnSizes calls a function whenever the vault has changed places of sizes.
func (s *Store) OnSizes(fn func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sizesMoved = fn
}

// sizesOf reads the sizes of a note.
func (s *Store) sizesOf(entry string) (sizes []*size, err error) {
	var found bool
	err = s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='folio_sizes')`).Scan(&found)
	if err != nil || !found {
		return nil, err
	}
	rows, err := s.db.Query(`SELECT id,place FROM folio_sizes WHERE entry=? AND size IS NOT NULL ORDER BY cursor`, entry)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		one := new(size)
		if err = rows.Scan(&one.id, &one.was); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(one.was), &one.place); err != nil {
			return nil, err
		}
		sizes = append(sizes, one)
	}
	return sizes, rows.Err()
}

// noteSizes are those of a note in this change.
func (w *work) noteSizes(id string) ([]*size, error) {
	sizes, known := w.sizes[id]
	if known {
		return sizes, nil
	}
	sizes, err := w.s.sizesOf(id)
	w.sizes[id] = sizes
	return sizes, err
}

// moveSizes keeps the sizes of a note with their blocks when its links are corrected.
func (w *work) moveSizes(id, before string, changes []links.Change) error {
	sizes, err := w.noteSizes(id)
	if err != nil || len(sizes) == 0 {
		return err
	}
	before, changes = browserLines(before, changes)
	old, now := links.NewBlocks(before), links.NewBlocks(links.Apply(before, changes))
	for _, one := range sizes {
		one.place = follow(one.place, old, now, changes)
	}
	return nil
}

// follow is where a block is, and how it is found, after links were corrected. Without the
// block, its size waits for it as before.
func follow(p BlockPlace, before, after *links.Blocks, changes []links.Change) BlockPlace {
	from, ok := offset.Bytes(before.Text, p.From)
	var nth int
	if p.Nth != nil {
		from, nth, ok = before.Find(links.Mark{File: p.File, Start: p.Start, Nth: *p.Nth})
	}
	if !ok {
		return p
	}
	// The note can have got shorter where no device saw it. Then this is all that is left.
	length, _ := offset.Bytes(before.Text[from:], p.To-p.From)
	if length == 0 {
		return p
	}
	start, end := moved(from, changes), moved(from+length, changes)
	p.From = offset.UTF16(after.Text[:start])
	p.To = p.From + offset.UTF16(after.Text[start:end])
	if p.Nth != nil {
		mark := after.At(start, end)
		// More of them are on their way when there are fewer than the size knows.
		p.File, p.Start, p.Nth = mark.File, mark.Start, new(mark.Nth+*p.Nth-nth)
	}
	return p
}

// moved is a place in a text after changes. One inside of a link goes to its end.
func moved(at int, changes []links.Change) int {
	grown := 0
	for _, c := range changes {
		if c.From >= at {
			break
		}
		at = max(at, c.To)
		grown += len(c.Text) - (c.To - c.From)
	}
	return at + grown
}

// browserLines gives a text the line breaks that the browser counts with, each of them one
// character. The changes, which are never across lines, stay at their words.
func browserLines(text string, changes []links.Change) (string, []links.Change) {
	if !strings.Contains(text, "\r") {
		return text, changes
	}
	var out strings.Builder
	last, now := 0, make([]links.Change, len(changes))
	for i, c := range changes {
		lineBreaks.WriteString(&out, text[last:c.From])
		now[i] = links.Change{From: out.Len(), To: out.Len() + c.To - c.From, Text: c.Text}
		out.WriteString(text[c.From:c.To])
		last = c.To
	}
	lineBreaks.WriteString(&out, text[last:])
	return out.String(), now
}

var lineBreaks = strings.NewReplacer("\r\n", "\n", "\r", "\n")

// renameSizes follows the pictures that another program renamed together with the links to
// them, so that there is nothing left to correct.
func (w *work) renameSizes() error {
	var names map[string]map[string]bool // by the name before
	for id, h := range w.heads {
		old := w.s.items[id]
		if old == nil || old == h || h.Deleted || h.Kind != KindNote || h.Text == old.Text {
			continue
		}
		sizes, err := w.noteSizes(id)
		if err != nil {
			return err
		}
		if len(sizes) == 0 {
			continue
		}
		if names == nil {
			names = map[string]map[string]bool{}
			for id, h := range w.heads {
				if old := w.s.items[id]; old != nil && old != h && !h.Deleted {
					addName(names, old.Path, h.Path)
				}
			}
		}
		before, _ := browserLines(old.Text, nil)
		text, _ := browserLines(h.Text, nil)
		shown, blocks := links.NewBlocks(before), links.NewBlocks(text)
		for _, one := range sizes {
			if f := one.place.File; f != nil && shows(shown, *f) {
				one.place = renamed(one.place, blocks, names)
			}
		}
	}
	return nil
}

func addName(names map[string]map[string]bool, before, now string) {
	was, is := fileName(before), fileName(now)
	if was == is {
		return
	}
	if names[was] == nil {
		names[was] = map[string]bool{}
	}
	names[was][is] = true
}

// fileName is the name of a file as links write it, with or without the ending of a note.
func fileName(p string) string {
	return links.Form(strings.TrimSuffix(strings.TrimSpace(path.Base(p)), ".md"))
}

func shows(blocks *links.Blocks, file string) bool {
	_, _, found := blocks.Find(links.Mark{File: &file})
	return found
}

// renamed finds the picture of a size by the names that its file has now. It stays as it is
// when the text still shows the one that the size knows, or none of the others.
func renamed(p BlockPlace, blocks *links.Blocks, names map[string]map[string]bool) BlockPlace {
	if p.Nth == nil || shows(blocks, *p.File) {
		return p
	}
	now := names[fileName(*p.File)]
	var shown []links.Embed
	for _, e := range blocks.Embeds {
		if now[fileName(e.File)] {
			shown = append(shown, e)
		}
	}
	if len(shown) == 0 {
		return p
	}
	nth := min(*p.Nth, len(shown)-1)
	e := shown[nth]
	p.From = offset.UTF16(blocks.Text[:e.From])
	p.To = p.From + offset.UTF16(blocks.Text[e.From:e.To])
	p.File, p.Nth = &e.File, new(blocks.At(e.From, e.To).Nth+*p.Nth-nth)
	return p
}

// movedSizes are the places that this change has to write.
func (w *work) movedSizes() (moves []sizeMove, err error) {
	for _, entry := range slices.Sorted(maps.Keys(w.sizes)) {
		for _, one := range w.sizes[entry] {
			place, err := json.Marshal(one.place)
			if err != nil {
				return nil, err
			}
			if string(place) != one.was {
				moves = append(moves, sizeMove{entry, one.id, one.was, string(place)})
			}
		}
	}
	return moves, nil
}

// writeSize gives the size a new cursor as well, so that all devices hear of it.
func writeSize(db interface {
	Exec(string, ...any) (sql.Result, error)
}, m sizeMove) error {
	_, err := db.Exec(`INSERT INTO folio_sizes(entry,id,place,size)
		SELECT entry,id,?,size FROM folio_sizes WHERE entry=? AND id=? AND place=?`, m.Place, m.Entry, m.ID, m.Was)
	return err
}

// FindSizes looks for the pictures of sizes that just arrived, by note. The device can have
// chosen them before it heard that a file has another name.
func (s *Store) FindSizes(arrived map[string][]string) error {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var names map[string]map[string]bool // by an earlier name
	found := false
	for entry, ids := range arrived {
		h := s.items[entry]
		if h == nil || h.Kind != KindNote {
			continue
		}
		sizes, err := s.sizesOf(entry)
		if err != nil {
			return err
		}
		text, _ := browserLines(h.Text, nil)
		blocks := links.NewBlocks(text)
		for _, one := range sizes {
			if f := one.place.File; f == nil || !slices.Contains(ids, one.id) || shows(blocks, *f) {
				continue
			}
			if names == nil {
				if names, err = s.laterNames(); err != nil {
					return err
				}
			}
			one.place = renamed(one.place, blocks, names)
			place, err := json.Marshal(one.place)
			if err != nil {
				return err
			}
			if string(place) == one.was {
				continue
			}
			if err = writeSize(s.db, sizeMove{entry, one.id, one.was, string(place)}); err != nil {
				return err
			}
			found = true
		}
	}
	if found {
		s.sizesMoved()
	}
	return nil
}

// laterNames are those that files have now, by each name that they had before.
func (s *Store) laterNames() (map[string]map[string]bool, error) {
	rows, err := s.db.Query(`SELECT DISTINCT id,path FROM vault_paths WHERE path<>''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	names := map[string]map[string]bool{}
	for rows.Next() {
		var id, p string
		if err = rows.Scan(&id, &p); err != nil {
			return nil, err
		}
		if h := s.items[id]; h != nil && !h.Deleted {
			addName(names, p, h.Path)
		}
	}
	return names, rows.Err()
}
