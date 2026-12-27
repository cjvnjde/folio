package server

import (
	"cmp"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"net/http"
	"strconv"
	"unicode/utf8"

	"folio/internal/bell"
	"folio/internal/vault"
	"folio/internal/wire"
)

// sizes keeps how large the owner made the pictures, tables and other blocks of notes, for
// all devices. They are no part of the Markdown. The browser finds the block of a size and
// follows it through edits, see web/src/sync/blockSizes.ts. Here the last change counts. Only
// when a file gets another name, the vault changes it here too: internal/vault/sizes.go.
type sizes struct {
	db      *sql.DB
	changed bell.Bell
}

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

// A row gets a new cursor with every change, and none is used twice. One without a size
// tells the devices that have it to forget theirs.
func newSizes(db *sql.DB) (*sizes, error) {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS folio_sizes (
 cursor INTEGER PRIMARY KEY AUTOINCREMENT,
 entry TEXT NOT NULL,
 id TEXT NOT NULL,
 place TEXT,
 size TEXT,
 UNIQUE(entry,id) ON CONFLICT REPLACE
);
CREATE TRIGGER IF NOT EXISTS folio_sizes_purged AFTER INSERT ON vault_purged BEGIN
 DELETE FROM folio_sizes WHERE entry=NEW.id;
END;`)
	return &sizes{db: db}, err
}

// after lists what changed since a cursor. One that is ahead comes from before a backup was
// restored, and gets everything.
func (s *sizes) after(cursor int64) (Sizes, error) {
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
		var place, size sql.NullString
		if err := rows.Scan(&at, &one.Entry, &one.ID, &place, &size); err != nil {
			return page, err
		}
		if size.Valid {
			one.Place, one.Size = new(vault.BlockPlace), new(BlockSize)
			if err := cmp.Or(json.Unmarshal([]byte(place.String), one.Place), json.Unmarshal([]byte(size.String), one.Size)); err != nil {
				return page, err
			}
		}
		page.Sizes = append(page.Sizes, one)
		page.Cursor = max(page.Cursor, at)
	}
	return page, rows.Err()
}

func (s *sizes) change(changes []KeptSize) error {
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
		var oldPlace, oldSize, place, size sql.NullString
		err := tx.QueryRow(`SELECT place,size FROM folio_sizes WHERE entry=? AND id=?`, one.Entry, one.ID).Scan(&oldPlace, &oldSize)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if one.Size != nil {
			if size, err = encoded(one.Size); err != nil {
				return err
			}
		} else if one.Place != nil {
			// Another device may have taken the size away.
			size = oldSize
		}
		if size.Valid {
			if place, err = encoded(one.Place); err != nil {
				return err
			}
		}
		if place == oldPlace && size == oldSize {
			continue
		}
		if _, err := tx.Exec(`INSERT INTO folio_sizes(entry,id,place,size) VALUES(?,?,?,?)`, one.Entry, one.ID, place, size); err != nil {
			return err
		}
		changed = true
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if changed {
		s.changed.Ring()
	}
	return nil
}

func encoded(v any) (sql.NullString, error) {
	text, err := json.Marshal(v)
	return sql.NullString{String: string(text), Valid: true}, err
}

// valid is as strict as the browser, which leaves out what it can't use.
func (one KeptSize) valid() bool {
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

func (s *Server) blockSizes(w http.ResponseWriter, r *http.Request) {
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err != nil || after < 0 {
		wire.Fail(w, http.StatusBadRequest, "Invalid cursor")
		return
	}
	page, err := s.sizes.after(after)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, page)
}

func (s *Server) changeSizes(w http.ResponseWriter, r *http.Request) {
	var in SizesChange
	if !wire.Read(w, r, &in, 4<<20) {
		return
	}
	for _, one := range in.Changes {
		if !one.valid() {
			wire.Fail(w, http.StatusUnprocessableEntity, "Not a size")
			return
		}
	}
	if err := s.sizes.change(in.Changes); err != nil {
		problem(w, err)
		return
	}
	arrived := map[string][]string{}
	for _, one := range in.Changes {
		if one.Place != nil {
			arrived[one.Entry] = append(arrived[one.Entry], one.ID)
		}
	}
	if err := s.store.FindSizes(arrived); err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}
