package vault

// What the owner collapsed in notes, on any device, is in the table folio_folds and not in the
// Markdown. A section goes by the key that links.Section and the browser give it, which
// comes from its title. So nothing has to be found again after an edit: when a title changes,
// the browser that shows the note sends both keys. The last change counts.

// A row gets a new cursor with every change, and none is used twice. One that is not turned
// tells the devices that have it to forget it.
const foldSchema = `
CREATE TABLE IF NOT EXISTS folio_folds(
 cursor INTEGER PRIMARY KEY AUTOINCREMENT,
 entry TEXT NOT NULL,
 section TEXT NOT NULL,
 turned INTEGER NOT NULL,
 UNIQUE(entry,section) ON CONFLICT REPLACE);
CREATE TRIGGER IF NOT EXISTS folio_folds_purged AFTER INSERT ON vault_purged BEGIN
 DELETE FROM folio_folds WHERE entry=NEW.id;
END;
`

// Folds are the sections of a note that show other than their Markdown says.
func (s *Store) Folds(entry string) (map[string]bool, error) {
	rows, err := s.db.Query(`SELECT section FROM folio_folds WHERE entry=? AND turned`, entry)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	turned := map[string]bool{}
	for rows.Next() {
		var section string
		if err := rows.Scan(&section); err != nil {
			return nil, err
		}
		turned[section] = true
	}
	return turned, rows.Err()
}

// NoFolds is the cursor of a device that doesn't know anything yet.
const NoFolds = -1

// FoldsAfter lists what changed in all notes since a cursor. One that is ahead comes from
// before a backup was restored, and gets everything.
func (s *Store) FoldsAfter(cursor int64) (Folds, error) {
	page := Folds{Folds: []KeptFold{}}
	err := s.db.QueryRow(`SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='folio_folds'),0)`).Scan(&page.Cursor)
	if err != nil {
		return page, err
	}
	if cursor > page.Cursor {
		cursor = NoFolds
	}
	// A device that knows nothing has nothing to forget.
	rows, err := s.db.Query(`SELECT cursor,entry,section,turned FROM folio_folds
		WHERE cursor>?1 AND (?1>=0 OR turned) ORDER BY cursor`, cursor)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		var one KeptFold
		var at int64
		if err := rows.Scan(&at, &one.Entry, &one.Section, &one.Turned); err != nil {
			return page, err
		}
		page.Folds = append(page.Folds, one)
		page.Cursor = max(page.Cursor, at)
	}
	return page, rows.Err()
}

// SaveFolds collapses or opens sections of one note.
func (s *Store) SaveFolds(entry string, folds []Fold) error {
	changes := make([]KeptFold, 0, len(folds))
	for _, fold := range folds {
		changes = append(changes, KeptFold{Entry: entry, Fold: fold})
	}
	return s.ChangeFolds(changes)
}

// ChangeFolds takes over what was collapsed or opened. The same again changes nothing.
func (s *Store) ChangeFolds(changes []KeptFold) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	changed := false
	for _, one := range changes {
		// Nobody has to forget what no device ever heard of, and nothing comes back for a note
		// that was deleted for good.
		result, err := tx.Exec(`INSERT INTO folio_folds(entry,section,turned) SELECT ?1,?2,?3
			WHERE NOT EXISTS(SELECT 1 FROM vault_purged WHERE id=?1)
			AND coalesce((SELECT turned FROM folio_folds WHERE entry=?1 AND section=?2),FALSE)<>?3`, one.Entry, one.Section, one.Turned)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil {
			return err
		} else if n > 0 {
			changed = true
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if changed {
		s.folded.Ring()
	}
	return nil
}

// WatchFolds tells about changes of what is collapsed, until the returned function is called.
func (s *Store) WatchFolds() (<-chan struct{}, func()) { return s.folded.Watch() }
