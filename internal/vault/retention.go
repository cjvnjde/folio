package vault

import (
	"context"
	"database/sql"
	"log"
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
	if h.Deleted {
		if old != nil && old.Deleted {
			return nil
		}
		grace = trashPeriod
	} else if h.Kind != KindAsset {
		if old != nil && old.Deleted {
			_, err := tx.Exec(`DELETE FROM vault_retention WHERE id=?`, h.ID)
			return err
		}
		return nil
	}
	_, err := tx.Exec(`INSERT OR REPLACE INTO vault_retention VALUES(?,?)`, h.ID, received.Add(grace).UnixNano())
	return err
}

// RunRetention catches up after downtime without sweeping on every restart.
// The writer lock also serializes this worker with shutdown and recovery.
func (s *Store) RunRetention(ctx context.Context) {
	for {
		s.mu.Lock()
		select {
		case <-s.stop:
			s.mu.Unlock()
			return
		case <-ctx.Done():
			s.mu.Unlock()
			return
		default:
		}
		next, err := s.runDue(time.Now().UTC())
		s.mu.Unlock()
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

func (s *Store) runDue(now time.Time) (time.Time, error) {
	var due int64
	if err := s.db.QueryRow(`SELECT next_sweep FROM vault_schedule`).Scan(&due); err != nil {
		return time.Time{}, err
	}
	if now.UnixNano() < due {
		return time.Unix(0, due), nil
	}
	if err := s.sweep(now); err != nil {
		return time.Time{}, err
	}
	next := now.UTC().Truncate(day).Add(day)
	_, err := s.db.Exec(`UPDATE vault_schedule SET next_sweep=?`, next.UnixNano())
	return next, err
}

func (s *Store) sweep(now time.Time) error {
	if err := s.finish(); err != nil {
		return err
	}
	if err := s.reconcile(true); err != nil {
		return err
	}
	rows, err := s.db.Query(`SELECT id FROM vault_retention WHERE deadline<=?`, now.UnixNano())
	if err != nil {
		return err
	}
	defer rows.Close()
	expired := map[string]bool{}
	assets := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		h := s.items[id]
		if h.Deleted {
			expired[id] = true
		} else if h.Kind == KindAsset {
			assets[id] = true
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(assets) > 0 {
		if err := s.protectReferences(assets, expired); err != nil {
			return err
		}
	}
	ids := make([]string, 0, len(assets)+len(expired))
	for id := range expired {
		ids = append(ids, id)
	}
	for id := range assets {
		ids = append(ids, id)
	}
	return s.purge(ids)
}
