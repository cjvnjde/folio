package vault

import (
	"database/sql"
	"fmt"
	"log"
)

// schemaVersion grows when an older server could no longer use the tables, or when
// something has to be done to them once. An older server doesn't start with them.
//
//   - 1: the first one
//   - 2: only the last revision of an entry has the state of its merges
const schemaVersion = 2

// withoutState is the head of a revision without the state of its merges. That
// describes every edit since the note was new, so a copy with each revision would
// take more and more space, and only the last one is ever read.
const withoutState = `CAST(json_remove(CAST(head AS TEXT),'$.State') AS BLOB)`

// upgrade creates the tables, or brings those of an earlier version up to date. It
// says whether that made them much smaller.
func upgrade(tx *sql.Tx) (smaller bool, err error) {
	version, err := storedVersion(tx)
	if err != nil {
		return false, err
	}
	if version > schemaVersion {
		return false, fmt.Errorf("a newer version of Folio has used this data (format %d, this one knows %d): update Folio, or restore a backup from before the update", version, schemaVersion)
	}
	if _, err = tx.Exec(schema); err != nil {
		return false, err
	}
	// An earlier version had the operations of a device by path, which no query could
	// use: see uploadsOf. Now device_operations has them by cursor.
	if _, err = tx.Exec(`DROP INDEX IF EXISTS submitted_paths`); err != nil {
		return false, err
	}
	// This column came later. An earlier version of Folio can still use the table with it.
	var versions bool
	if err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('vault_pdf_text') WHERE name='version')`).Scan(&versions); err != nil {
		return false, err
	}
	if !versions {
		if _, err = tx.Exec(`ALTER TABLE vault_pdf_text ADD COLUMN version INTEGER NOT NULL DEFAULT 0`); err != nil {
			return false, err
		}
	}
	if err = initRetention(tx); err != nil {
		return false, err
	}
	if version < 2 {
		changed, err := tx.Exec(`UPDATE vault_revisions SET head=` + withoutState + `
			WHERE cursor NOT IN (SELECT max(cursor) FROM vault_revisions GROUP BY id)
			AND json_type(CAST(head AS TEXT),'$.State') IS NOT NULL`)
		if err != nil {
			return false, err
		}
		rows, err := changed.RowsAffected()
		if err != nil {
			return false, err
		}
		smaller = rows > 0
	}
	_, err = tx.Exec(`INSERT OR IGNORE INTO vault_schema VALUES(?)`, schemaVersion)
	return smaller, err
}

// storedVersion is zero for a new database.
func storedVersion(tx *sql.Tx) (version int, err error) {
	var found bool
	if err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='vault_schema')`).Scan(&found); err != nil || !found {
		return 0, err
	}
	err = tx.QueryRow(`SELECT coalesce(max(version),0) FROM vault_schema`).Scan(&version)
	return version, err
}

// shrink gives unused space back to the disk, if there is a lot of it or if the rows
// just became much smaller, which leaves half-empty pages that SQLite doesn't count.
// By itself it only uses the space again for new rows. This needs room for a second
// copy of what is left, so a full disk must not keep the vault from opening.
func (s *Store) shrink(smaller bool) {
	const enough = 4 << 20
	var size, unused int64
	err := s.db.QueryRow(`SELECT page_count*page_size, freelist_count*page_size
		FROM pragma_page_count, pragma_freelist_count, pragma_page_size`).Scan(&size, &unused)
	if err == nil && (smaller || unused >= enough && unused >= size/4) {
		if _, err = s.db.Exec(`VACUUM`); err == nil {
			_, err = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
		}
	}
	if err != nil {
		log.Printf("could not shrink the database, new data uses its free space: %v", err)
	}
}
