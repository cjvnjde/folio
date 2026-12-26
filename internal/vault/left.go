package vault

import (
	"cmp"
	"database/sql"
	"errors"
	"io/fs"
	"maps"
	"path"
	"slices"
)

// A folder that goes to the trash or gets another name stays on disk when it holds
// files that Folio doesn't track, which Folio never removes. Such a folder is no
// folder of the vault: a scan would otherwise take it for a new one, again after
// every trash. Folio remembers it for as long as it is there with nothing of the
// vault in it. A folder of the vault can take its place.

// loadLeft reads the folders that Folio left on disk.
func (s *Store) loadLeft() error {
	rows, err := s.db.Query(`SELECT path FROM vault_leftovers`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var p string
		if err = rows.Scan(&p); err != nil {
			return err
		}
		s.left[s.key(p)] = p
	}
	return rows.Err()
}

// recordLeft keeps the folders that a change could not remove, with the change.
func recordLeft(tx *sql.Tx, paths []string) error {
	for _, p := range paths {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO vault_leftovers VALUES(?)`, p); err != nil {
			return err
		}
	}
	return nil
}

// isLeft tells whether a folder that Folio left is at the path. Only a folder can
// have that path.
func (s *Store) isLeft(p string) bool { return s.left[s.key(p)] != "" }

// taken tells whether an entry of a kind can't have the path.
func (s *Store) taken(p string, kind Kind) bool {
	return s.occupied(p) || kind != KindFolder && s.isLeft(p)
}

// staying finds out whether a folder of the vault is at a path that would stay there
// when it goes to the trash or gets another name. A file can't have its path then.
func (s *Store) staying() func(p string) bool {
	folders := map[string]string{} // by key
	for _, h := range s.items {
		if !h.Deleted && h.Kind == KindFolder {
			folders[s.key(h.Path)] = h.Path
		}
	}
	return func(p string) bool {
		folder := folders[s.key(p)]
		return folder != "" && s.holdsOthers(folder)
	}
}

// holdsOthers tells whether a folder on disk holds anything that Folio doesn't track
// and would not remove with it.
func (s *Store) holdsOthers(folder string) (others bool) {
	tracked := map[string]bool{s.key(folder): true}
	for _, h := range s.items {
		if !h.Deleted && nested(h.Path, folder) {
			tracked[s.key(h.Path)] = true
		}
	}
	// The walk only ends early, with others set.
	_ = fs.WalkDir(s.root.FS(), folder, func(p string, e fs.DirEntry, err error) error {
		others = err != nil && !errors.Is(err, fs.ErrNotExist) ||
			err == nil && !tracked[s.key(p)] && !negligible(e.Name())
		if others {
			return fs.SkipAll
		}
		return nil
	})
	return others
}

// withoutLeft takes the folders that Folio left out of what a scan found, and
// returns their keys. One with a file of the vault below it, or a folder that
// someone made there, is a folder again.
func (s *Store) withoutLeft(files map[string]diskFile) (stays map[string]bool) {
	stays = map[string]bool{}
	if len(s.left) == 0 {
		return stays
	}
	folders := map[string]bool{}
	for _, h := range s.items {
		if !h.Deleted && h.Kind == KindFolder {
			folders[h.Path] = true
		}
	}
	// By key: a folder around one can have got its name in another case since.
	empty := map[string]bool{}
	for p, f := range files {
		if f.kind == KindFolder && !f.absent && !folders[p] && s.isLeft(p) {
			empty[p] = true
		}
	}
	for q := range files {
		if empty[q] {
			continue
		}
		for p := range empty {
			if nested(q, p) {
				delete(empty, p)
			}
		}
	}
	for p := range empty {
		delete(files, p)
		stays[s.key(p)] = true
	}
	return stays
}

// forgetLeft removes the folders that Folio left and that are empty by now, and
// forgets those that are gone or are folders of the vault again.
func (s *Store) forgetLeft() error {
	if !s.allRead {
		return nil // a folder that could not be read may still be there
	}
	// The inner ones first: an outer one is empty only without them.
	keys := slices.SortedFunc(maps.Keys(s.left), func(a, b string) int {
		return cmp.Compare(len(s.left[b]), len(s.left[a]))
	})
	for _, key := range keys {
		p := s.left[key]
		if s.stays[key] {
			if remove(s.root, p) != nil {
				continue
			}
			if err := syncDir(s.root, path.Dir(p)); err != nil {
				return err
			}
		}
		if _, err := s.db.Exec(`DELETE FROM vault_leftovers WHERE path=?`, p); err != nil {
			return err
		}
		delete(s.left, key)
		delete(s.stays, key)
	}
	return nil
}
