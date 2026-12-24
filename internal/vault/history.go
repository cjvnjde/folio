package vault

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

const revCols = `cursor,op_id,head,summary`

type scanner interface{ Scan(...any) error }

// receipt reads a revision as a receipt, without the text of the note.
func receipt(row scanner) (Receipt, error) {
	var r Receipt
	var buf []byte
	if err := row.Scan(&r.Cursor, &r.OpID, &buf, &r.Merge); err != nil {
		return Receipt{}, err
	}
	var h item
	if err := json.Unmarshal(buf, &h); err != nil {
		return Receipt{}, err
	}
	r.Entry = h.Entry
	return r, nil
}

// Changes pages through the feed after a cursor. A client that keeps a copy of
// a note compares its hash and reads the note again.
func (s *Store) Changes(after int64, limit int) ([]Receipt, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if after < s.purgeCursor || after > s.cursor {
		return nil, ErrRefresh
	}
	if limit <= 0 {
		limit = 100
	}
	rows, err := s.db.Query(`SELECT `+revCols+` FROM vault_revisions WHERE cursor>? ORDER BY cursor LIMIT ?`, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Receipt{}
	for rows.Next() {
		r, err := receipt(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// A page of the history ends after this many revisions or bytes of text.
const (
	historyPageSize  = 100
	historyPageBytes = 16 << 20
)

// History returns a descending page, exclusive of before, or the newest one
// without it. A byte bound may end a page before limit; continue with the last
// revision until empty.
func (s *Store) History(id string, before int64, limit int) ([]Revision, error) {
	if limit <= 0 || limit > historyPageSize {
		limit = historyPageSize
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.items[id] == nil {
		return nil, ErrNotFound
	}
	if before == 0 {
		before = s.items[id].Revision + 1
	}
	rows, err := s.db.Query(`SELECT head,edited,actor,source,summary,alternative FROM vault_revisions WHERE id=? AND revision<? ORDER BY revision DESC LIMIT ?`, id, before, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Revision{}
	size := 0
	for rows.Next() {
		r, err := s.scanRevision(rows)
		if err != nil {
			return nil, err
		}
		size += len(r.Text)
		if r.Alternative != nil {
			size += len(*r.Alternative)
		}
		if size > historyPageBytes {
			break
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) scanRevision(row scanner) (Revision, error) {
	var h item
	var buf []byte
	var r Revision
	var at, alternative string
	if err := row.Scan(&buf, &at, &r.Actor, &r.Source, &r.Merge, &alternative); err != nil {
		return Revision{}, err
	}
	if err := json.Unmarshal(buf, &h); err != nil {
		return Revision{}, err
	}
	var err error
	if r.At, err = time.Parse(time.RFC3339Nano, at); err != nil {
		return Revision{}, err
	}
	if err = s.hydrate(&h); err != nil {
		return Revision{}, err
	}
	r.Entry = h.Entry
	r.BranchFrom = h.BranchFrom
	r.Text = h.Text
	switch {
	case h.Kind == KindNote && alternative != "":
		text, err := s.blobs.ReadFile(alternative)
		if err != nil {
			return Revision{}, err
		}
		r.Alternative = new(string(text))
	case h.Kind == KindAsset && TextPath(h.Path):
		text, err := s.fileText(h.Hash)
		if err != nil || text == nil {
			return r, err
		}
		r.Text = *text
		if alternative != "" {
			r.Alternative, err = s.fileText(alternative)
		}
		return r, err
	}
	return r, nil
}

// fileText reads the text of an attachment, without a byte order mark. It returns nil
// for what can't be the text of a note either.
func (s *Store) fileText(digest string) (*string, error) {
	info, err := s.blobs.Lstat(digest)
	if err != nil || info.Size() > MaxNoteBytes {
		return nil, err
	}
	data, err := s.blobs.ReadFile(digest)
	if err != nil || !validNote(string(data)) {
		return nil, err
	}
	return new(strings.TrimPrefix(string(data), "\ufeff")), nil
}

// Replay lets adapters check an authenticated idempotency key before rereading
// a base revision that may have advanced since the first request.
func (s *Store) Replay(opID, argsHash string) (Receipt, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.replay(opID, argsHash)
}

// replay finds the receipt of an operation that was applied before.
func (s *Store) replay(opID, digest string) (Receipt, error) {
	var stored string
	var c int64
	err := s.db.QueryRow(`SELECT digest,cursor FROM vault_operations WHERE op_id=?1
 		UNION ALL SELECT '',0 FROM vault_retired_ops WHERE op_id=?1`, opID).Scan(&stored, &c)
	if errors.Is(err, sql.ErrNoRows) {
		return Receipt{}, ErrNotFound
	}
	if err != nil {
		return Receipt{}, err
	}
	if c == 0 {
		return Receipt{}, ErrStale
	}
	if stored != digest {
		return Receipt{}, errReuse
	}
	r, err := receipt(s.db.QueryRow(`SELECT `+revCols+` FROM vault_revisions WHERE cursor=?`, c))
	if err != nil {
		return Receipt{}, err
	}
	h := item{Entry: r.Entry}
	if err = s.hydrate(&h); err != nil {
		return Receipt{}, err
	}
	r.Text = h.Text
	return r, nil
}

// revision reads one state of an entry, without the text of a note, and its
// cursor.
func (s *Store) revision(id string, rev int64) (*item, int64, error) {
	var buf []byte
	var c int64
	var h item
	err := s.db.QueryRow(`SELECT head,cursor FROM vault_revisions WHERE id=? AND revision=?`, id, rev).Scan(&buf, &c)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, ErrNotFound
	}
	if err != nil {
		return nil, 0, err
	}
	if err = json.Unmarshal(buf, &h); err != nil {
		return nil, 0, err
	}
	return &h, c, nil
}
