package vault

import (
	"database/sql"
	"encoding/hex"
	"errors"
	"io/fs"
)

// Purged distinguishes a retired identity from a new one during Git import.
func (s *Store) Purged(id string) (bool, error) {
	var found bool
	err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM vault_purged WHERE id=?)`, id).Scan(&found)
	return found, err
}

// ClearTrash affects only existing tombstones. A live attachment that loses
// its last reference here remains available until the next scheduled sweep.
func (s *Store) ClearTrash() error { return s.clearTrash(nil) }

// ClearTrashAt protects a reviewed trash list from changes between MCP calls.
func (s *Store) ClearTrashAt(cursor int64) error { return s.clearTrash(&cursor) }

func (s *Store) clearTrash(cursor *int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.finish(); err != nil {
		return err
	}
	if cursor != nil && *cursor != s.cursor {
		return ErrStale
	}
	var ids []string
	for id, h := range s.items {
		if h.Deleted {
			ids = append(ids, id)
		}
	}
	return s.purge(ids)
}

// Purges use the same durable roll-forward journal as edits. Only orphan
// assets have a working file; a tombstone's path may have a new occupant.
func (s *Store) purge(ids []string) error {
	if len(ids) > 0 {
		b := batch{Purge: ids}
		for _, id := range ids {
			h := s.items[id]
			if !h.Deleted {
				b.Disk = append(b.Disk, delta{Path: h.Path, Before: h.Hash})
			}
		}
		if err := s.commit(&b); err != nil {
			return err
		}
	}
	return s.collectBlobs()
}

func hasChats(q interface{ QueryRow(string, ...any) *sql.Row }) (bool, error) {
	var found bool
	err := q.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ai_turns')`).Scan(&found)
	return found, err
}

// Retain only identity fences, not the old receipts, paths or content. One
// new cursor invalidates every older manifest, even when no live rows remain.
func purgeRecords(tx *sql.Tx, ids []string, cursor int64) error {
	for _, id := range ids {
		if _, err := tx.Exec(`INSERT INTO vault_purged VALUES(?,?)`, id, cursor); err != nil {
			return err
		}
	}
	const items = `(SELECT id FROM vault_purged WHERE cursor=?1)`
	const revisions = `(SELECT cursor FROM vault_revisions WHERE id IN ` + items + `)`
	for _, stmt := range []string{
		`INSERT OR IGNORE INTO vault_gc SELECT json_extract(CAST(head AS TEXT),'$.hash') FROM vault_revisions WHERE id IN ` + items,
		`INSERT OR IGNORE INTO vault_gc SELECT alternative FROM vault_revisions WHERE id IN ` + items,
		`INSERT OR IGNORE INTO vault_gc SELECT submitted FROM vault_operations WHERE cursor IN ` + revisions,
		`INSERT OR IGNORE INTO vault_gc SELECT base FROM vault_operations WHERE cursor IN ` + revisions,
		`INSERT INTO vault_retired_ops SELECT op_id FROM vault_operations WHERE cursor IN ` + revisions,
		`DELETE FROM vault_operations WHERE cursor IN ` + revisions,
		`DELETE FROM vault_revisions WHERE id IN ` + items,
		`DELETE FROM vault_paths WHERE id IN ` + items,
		`DELETE FROM vault_upload_aliases WHERE canonical IN ` + items,
		`DELETE FROM vault_retention WHERE id IN ` + items,
	} {
		if _, err := tx.Exec(stmt, cursor); err != nil {
			return err
		}
	}
	// The vault can be opened without the AI service. If installed, erase the
	// page's private chat too, including replies that finish after deletion.
	chats, err := hasChats(tx)
	if err != nil || !chats {
		return err
	}
	if _, err = tx.Exec(`DELETE FROM ai_turns WHERE document_id IN `+items, cursor); err != nil {
		return err
	}
	_, err = tx.Exec(`CREATE TRIGGER IF NOT EXISTS vault_retired_chat BEFORE INSERT ON ai_turns
		WHEN EXISTS(SELECT 1 FROM vault_purged WHERE id=NEW.document_id) BEGIN SELECT RAISE(IGNORE); END`)
	return err
}

// Called under the writer lock only after the journal is empty. The candidate
// list commits with the purge, so a crash can delay, but never precede, the
// reference check. Never sweep arbitrary files from the recovery directory.
func (s *Store) collectBlobs() error {
	var pending bool
	if err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM vault_gc)`).Scan(&pending); err != nil || !pending {
		return err
	}
	rows, err := s.db.Query(`SELECT hash FROM vault_gc WHERE hash<>''
		EXCEPT SELECT json_extract(CAST(head AS TEXT),'$.hash') FROM vault_revisions
		EXCEPT SELECT alternative FROM vault_revisions
		EXCEPT SELECT submitted FROM vault_operations
		EXCEPT SELECT base FROM vault_operations`)
	if err != nil {
		return err
	}
	var unreferenced []string
	for rows.Next() {
		var digest string
		if err := rows.Scan(&digest); err != nil {
			rows.Close()
			return err
		}
		if _, err := hex.DecodeString(digest); err != nil || len(digest) != 64 {
			rows.Close()
			return errors.New("invalid recovery object name")
		}
		unreferenced = append(unreferenced, digest)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	for _, digest := range unreferenced {
		if err := s.blobs.Remove(digest); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if _, err := s.db.Exec(`DELETE FROM vault_pdf_text WHERE hash=?`, digest); err != nil {
			return err
		}
	}
	if len(unreferenced) > 0 {
		s.pdfMu.Lock()
		for _, digest := range unreferenced {
			delete(s.pdfCache, digest)
		}
		s.pdfMu.Unlock()
	}
	if err = syncDir(s.blobs, "."); err != nil {
		return err
	}
	_, err = s.db.Exec(`DELETE FROM vault_gc`)
	return err
}
