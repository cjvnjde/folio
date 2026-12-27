package vault

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"maps"
	"slices"
	"time"
)

const (
	day         = 24 * time.Hour
	trashPeriod = 30 * day
	uploadGrace = time.Hour
)

// Use server receipt time, never the client's offline edit clock. On upgrade
// the first operation ending at or after a revision owns its batch, including
// implicit folder descendants. Use the first tombstone after the last live
// version so a losing edit doesn't restart the clock on a deleted item.
func initRetention(tx *sql.Tx) error {
	first := time.Now().UTC().Truncate(day).Add(day)
	result, err := tx.Exec(`INSERT OR IGNORE INTO vault_schedule VALUES(1,?)`, first.UnixNano())
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); n == 0 || err != nil {
		return err
	}
	rows, err := tx.Query(`WITH heads AS (
		SELECT id, cursor, json_extract(CAST(head AS TEXT),'$.kind') AS kind,
			coalesce(json_extract(CAST(head AS TEXT),'$.deleted'),0) AS deleted
		FROM vault_revisions WHERE cursor IN (SELECT max(cursor) FROM vault_revisions GROUP BY id)
	)
	SELECT id, kind, deleted, (
		SELECT received FROM vault_operations WHERE cursor >= CASE WHEN h.deleted THEN (
			SELECT cursor FROM vault_revisions WHERE id=h.id AND revision=(
				SELECT coalesce(max(revision),0)+1 FROM vault_revisions
				WHERE id=h.id AND json_extract(CAST(head AS TEXT),'$.deleted') IS NULL
			)
		) ELSE h.cursor END ORDER BY cursor LIMIT 1
	) FROM heads h WHERE deleted OR kind='asset'`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var h item
		var received string
		if err := rows.Scan(&h.ID, &h.Kind, &h.Deleted, &received); err != nil {
			return err
		}
		at, err := time.Parse(time.RFC3339Nano, received)
		if err != nil {
			return err
		}
		if err = retain(tx, nil, &h, at); err != nil {
			return err
		}
	}
	return rows.Err()
}

func retain(tx *sql.Tx, old, h *item, received time.Time) error {
	grace := uploadGrace
	back := old != nil && old.Deleted && !h.Deleted
	switch {
	case h.Deleted && old != nil && old.Deleted:
		return nil
	case h.Deleted:
		grace = trashPeriod
	case h.Kind != KindAsset:
		if back {
			_, err := tx.Exec(`DELETE FROM vault_retention WHERE id=?`, h.ID)
			return err
		}
		return nil
	case back:
		// Someone wants this file, even if nothing mentions it yet.
		grace = trashPeriod
	case old != nil:
		// Another name or content takes nothing of the time that it still has.
		_, err := tx.Exec(`INSERT INTO vault_retention VALUES(?,?) ON CONFLICT(id) DO UPDATE SET deadline=max(deadline,excluded.deadline)`,
			h.ID, received.Add(grace).UnixNano())
		return err
	}
	_, err := tx.Exec(`INSERT OR REPLACE INTO vault_retention VALUES(?,?)`, h.ID, received.Add(grace).UnixNano())
	return err
}

// RunRetention catches up after downtime without sweeping on every restart.
func (s *Store) RunRetention(ctx context.Context) {
	for {
		next, err := s.runDue(ctx, time.Now().UTC())
		if s.canceled(ctx) != nil {
			return
		}
		if err != nil {
			log.Printf("the vault cleanup failed, will retry in an hour: %v", err)
			next = time.Now().Add(time.Hour)
		}
		select {
		case <-s.stop:
			return
		case <-ctx.Done():
			return
		case <-time.After(time.Until(next)):
		}
	}
}

// exclusive runs a part of the cleanup under the writer lock, which also
// serializes it with shutdown and recovery.
func (s *Store) exclusive(ctx context.Context, fn func() error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.canceled(ctx); err != nil {
		return err
	}
	return fn()
}

// canceled tells whether the vault closes. After that, any other error comes from it.
func (s *Store) canceled(ctx context.Context) error {
	select {
	case <-s.stop:
		return context.Canceled
	default:
		return ctx.Err()
	}
}

func (s *Store) runDue(ctx context.Context, now time.Time) (next time.Time, err error) {
	var due int64
	if err = s.exclusive(ctx, func() error {
		return s.db.QueryRow(`SELECT next_sweep FROM vault_schedule`).Scan(&due)
	}); err != nil {
		return time.Time{}, err
	}
	if now.UnixNano() < due {
		return time.Unix(0, due), nil
	}
	if err = s.sweep(ctx, now); err != nil {
		return time.Time{}, err
	}
	next = now.UTC().Truncate(day).Add(day)
	return next, s.exclusive(ctx, func() error {
		_, err := s.db.Exec(`UPDATE vault_schedule SET next_sweep=?`, next.UnixNano())
		return err
	})
}

// sweep deletes what was in the trash for long enough, and moves the files there
// that nothing mentions. A file that it moved there itself stays as long as an
// earlier version of a note mentions it.
func (s *Store) sweep(ctx context.Context, now time.Time) error {
	// The first part can read a lot, so it doesn't hold up anyone. Only what is added
	// meanwhile is left for the second one.
	if err := s.verify(ctx); err != nil {
		return err
	}
	versions, err := s.versionsOf(now)
	if err != nil {
		return err
	}
	if err = versions.read(ctx); err != nil {
		return err
	}
	texts, err := s.textsOf(ctx, now)
	if err != nil {
		return err
	}
	return s.exclusive(ctx, func() error {
		if err := s.finish(); err != nil {
			return err
		}
		if err := s.reconcile(false); err != nil {
			return err
		}
		if err := versions.read(ctx); err != nil {
			return err
		}
		return s.cleanUp(now, versions, texts)
	})
}

func (s *Store) cleanUp(now time.Time, versions *versionCheck, texts *textCheck) error {
	due, err := s.due(now)
	if err != nil {
		return err
	}
	if err = texts.lookFor(due); err != nil {
		return err
	}
	expired, unused := map[string]bool{}, map[string]bool{}
	for _, h := range due {
		if h.Deleted && !h.Unused {
			expired[h.ID] = true
		} else if !h.Deleted || versions.files[h.ID] {
			unused[h.ID] = true
		}
	}
	candidates := slices.Sorted(maps.Keys(unused))
	known, err := s.protectReferences(unused, expired, versions.mentioned, texts)
	if err != nil {
		return err
	}
	if !known {
		candidates = nil
	}
	remove := slices.Sorted(maps.Keys(expired))
	var discard, keep []string
	for _, id := range candidates {
		h := s.items[id]
		switch {
		case !unused[id]:
			if h.Deleted {
				keep = append(keep, id)
			}
		case h.Deleted:
			remove = append(remove, id)
		default:
			// One that Folio can't remove must not keep the others.
			if err := s.checkWrite(h.Path); errors.Is(err, ErrRejected) {
				continue
			} else if err != nil {
				return err
			}
			// The picture of a page means nothing without it.
			gone, err := s.withoutPage(h.Path, expired)
			if err != nil {
				return err
			}
			if gone {
				remove = append(remove, id)
			} else {
				discard = append(discard, id)
			}
		}
	}
	for _, id := range keep {
		if _, err := s.db.Exec(`UPDATE vault_retention SET deadline=? WHERE id=?`, now.Add(trashPeriod).UnixNano(), id); err != nil {
			return err
		}
	}
	if err := s.purge(remove); err != nil {
		return err
	}
	if err := s.discard(discard); err != nil {
		return err
	}
	return s.returnUsed(texts)
}

// due lists the entries whose time in the trash is over, and the attachments
// that are old enough to be mentioned somewhere.
func (s *Store) due(now time.Time) ([]*item, error) {
	rows, err := s.db.Query(`SELECT id FROM vault_retention WHERE deadline<=?`, now.UnixNano())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*item
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if h := s.items[id]; h != nil {
			out = append(out, h)
		}
	}
	return out, rows.Err()
}
