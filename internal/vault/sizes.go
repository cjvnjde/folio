package vault

import (
	"cmp"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"maps"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"folio/internal/links"
	"folio/internal/offset"
)

// How large the owner made the pictures, tables and other blocks of notes is in the table
// folio_sizes, for all devices. They are no part of the Markdown. A picture goes by its name,
// so its sizes change together with the links to it, also in notes that no device has open.
// A row gets a new cursor with every change, and none is used twice. One without a size
// tells the devices that have it to forget theirs.
const sizesSchema = `
CREATE TABLE IF NOT EXISTS folio_sizes (
 cursor INTEGER PRIMARY KEY AUTOINCREMENT,
 entry TEXT NOT NULL,
 id TEXT NOT NULL,
 place TEXT,
 size TEXT,
 UNIQUE(entry,id) ON CONFLICT REPLACE
);
CREATE TRIGGER IF NOT EXISTS folio_sizes_purged AFTER INSERT ON vault_purged BEGIN
 DELETE FROM folio_sizes WHERE entry=NEW.id;
END;
`

const (
	largestBlock = 16384 // pixels
	mostColumns  = 256
	widestColumn = 4096
	// In characters. A path has at most as many bytes, and the browser takes 200 code units
	// from the start of a block.
	longestMark = 4096
	// Of an ID and of the kind of a block.
	longestID = 128
)

// size is one that a note has, with the place of its block as this change leaves it.
type size struct {
	id, was string
	place   BlockPlace
}

// sizeMove is the new place of a block. Nothing happens if a device sent another one
// since Was.
type sizeMove struct{ Entry, ID, Was, Place string }

// WatchSizes tells about changes of block sizes, until the returned function is called.
func (s *Store) WatchSizes() (<-chan struct{}, func()) { return s.sized.Watch() }

// EntrySizes reads the current sizes of a note or file.
func (s *Store) EntrySizes(entry string) ([]KeptSize, error) {
	rows, err := s.db.Query(`SELECT id,place,size FROM folio_sizes WHERE entry=? AND size IS NOT NULL ORDER BY cursor`, entry)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []KeptSize
	for rows.Next() {
		var place, rawSize string
		one := KeptSize{Entry: entry, Place: new(BlockPlace), Size: new(BlockSize)}
		if err := rows.Scan(&one.ID, &place, &rawSize); err != nil {
			return nil, err
		}
		if err := cmp.Or(json.Unmarshal([]byte(place), one.Place), json.Unmarshal([]byte(rawSize), one.Size)); err != nil {
			return nil, err
		}
		out = append(out, one)
	}
	return out, rows.Err()
}

// SizesAfter lists what changed since a cursor. One that is ahead comes from before a backup was
// restored, and gets everything.
func (s *Store) SizesAfter(cursor int64) (Sizes, error) {
	page := Sizes{Sizes: []KeptSize{}}
	err := s.db.QueryRow(`SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='folio_sizes'),0)`).Scan(&page.Cursor)
	if err != nil {
		return page, err
	}
	if cursor > page.Cursor {
		cursor = 0
	}
	// A device without any has none to forget.
	rows, err := s.db.Query(`SELECT cursor,entry,id,place,size FROM folio_sizes
		WHERE cursor>?1 AND (?1>0 OR size IS NOT NULL) ORDER BY cursor`, cursor)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		var one KeptSize
		var at int64
		var place, rawSize sql.NullString
		if err := rows.Scan(&at, &one.Entry, &one.ID, &place, &rawSize); err != nil {
			return page, err
		}
		if rawSize.Valid {
			one.Place, one.Size = new(BlockPlace), new(BlockSize)
			if err := cmp.Or(json.Unmarshal([]byte(place.String), one.Place), json.Unmarshal([]byte(rawSize.String), one.Size)); err != nil {
				return page, err
			}
		}
		page.Sizes = append(page.Sizes, one)
		page.Cursor = max(page.Cursor, at)
	}
	return page, rows.Err()
}

// ChangeSizes takes over block sizes or removals. The same again changes nothing.
func (s *Store) ChangeSizes(changes []KeptSize) error {
	if len(changes) == 0 {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Write before reading, even if it is nothing: SQLite can't turn a read into a write
	// once another connection has written in between.
	if _, err := tx.Exec(`UPDATE folio_sizes SET size=size WHERE FALSE`); err != nil {
		return err
	}
	changed := false
	for _, one := range changes {
		var purged bool
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM vault_purged WHERE id=?)`, one.Entry).Scan(&purged); err != nil {
			return err
		}
		if purged {
			continue
		}
		var oldPlace, oldSize, place, rawSize sql.NullString
		err := tx.QueryRow(`SELECT place,size FROM folio_sizes WHERE entry=? AND id=?`, one.Entry, one.ID).Scan(&oldPlace, &oldSize)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if one.Size != nil {
			if rawSize, err = encodedSize(one.Size); err != nil {
				return err
			}
		} else if one.Place != nil {
			// Another device may have taken the size away.
			rawSize = oldSize
		}
		if rawSize.Valid {
			if place, err = encodedSize(one.Place); err != nil {
				return err
			}
		}
		if place == oldPlace && rawSize == oldSize {
			continue
		}
		if _, err := tx.Exec(`INSERT INTO folio_sizes(entry,id,place,size) VALUES(?,?,?,?)`, one.Entry, one.ID, place, rawSize); err != nil {
			return err
		}
		changed = true
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if changed {
		s.sized.Ring()
	}
	return nil
}

func encodedSize(v any) (sql.NullString, error) {
	text, err := json.Marshal(v)
	return sql.NullString{String: string(text), Valid: true}, err
}

// Valid is as strict as the browser, which leaves out what it can't use.
func (one KeptSize) Valid() bool {
	within := func(n, least, most int) bool { return n >= least && n <= most }
	short := func(text *string, most int) bool { return text == nil || utf8.RuneCountInString(*text) <= most }
	named := func(text string) bool { return text != "" && short(&text, longestID) }
	if !named(one.Entry) || !named(one.ID) || one.Size != nil && one.Place == nil {
		return false
	}
	if p := one.Place; p != nil {
		if !named(p.Kind) || p.From < 0 || p.To <= p.From || !short(p.File, longestMark) || !short(p.Start, longestMark) || p.Nth != nil && *p.Nth < 0 {
			return false
		}
	}
	if size := one.Size; size != nil {
		if !within(size.Width, 0, largestBlock) || !within(size.Height, 0, largestBlock) || len(size.Columns) > mostColumns {
			return false
		}
		for _, width := range size.Columns {
			if !within(width, 1, widestColumn) {
				return false
			}
		}
	}
	return true
}

// sizesOf reads the sizes of a note.
func (s *Store) sizesOf(entry string) (sizes []*size, err error) {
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
		s.sized.Ring()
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
