package vault

import (
	"database/sql"
	"errors"
	"path"

	"folio/internal/merge"
)

// Resolve the parent by identity, not the last known name of its directory.
// Missing path components are real folders, with their own revisions.
func (w *work) folder(p string) (string, error) {
	if w.s.occupied(p) {
		return "", reject("destination occupied by an unsupported file")
	}
	if p == "" {
		return "", nil
	}
	key := w.s.key(p)
	for _, h := range w.heads {
		if !h.Deleted && w.s.key(h.Path) == key {
			if h.Kind != KindFolder {
				return "", reject("destination is not a folder")
			}
			return h.ID, nil
		}
	}
	// The destination itself may have moved while this device was offline.
	// Resolve its stable identity from the path that the device saw; doing so
	// also exposes concurrent A-into-B / B-into-A cycles to layout.
	// A strict change names the folders as they are now, so a folder that had
	// this name before is another one. So does a device that moved it away itself.
	if !w.b.Op.Strict && w.seen > 0 && w.seen < w.s.cursor {
		var id string
		err := w.s.db.QueryRow(`SELECT min(id) FROM vault_paths AS p
 			WHERE path=?1 AND NOT EXISTS (
 				SELECT 1 FROM vault_paths AS q WHERE q.id=p.id AND q.cursor>p.cursor AND q.cursor<=?2
 			) AND NOT EXISTS (
 				SELECT 1 FROM vault_paths AS q JOIN vault_revisions AS r ON r.cursor=q.cursor
 				WHERE q.id=p.id AND q.cursor>max(?2,p.cursor) AND r.actor=?3
 			) HAVING count(DISTINCT id)=1`, p, w.seen, w.b.Op.DeviceID).Scan(&id)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", err
		}
		if h := w.heads[id]; h != nil && h.Kind == KindFolder && !h.Deleted {
			return id, nil
		}
	}
	parent, err := w.folder(parentPath(p))
	if err != nil {
		return "", err
	}
	h := w.add(newID(), p, KindFolder)
	h.Parent = parent
	return h.ID, nil
}

// locate gives an entry the name and the parent that the client chose, unless
// someone else changed the same one later.
func (w *work) locate(h *item, o Operation) error {
	if w.s.occupied(o.Path) {
		return reject("destination occupied by an unsupported file")
	}
	if !ValidPath(o.Path) || h.Kind != KindFolder && h.Kind != FileKind(o.Path) {
		return reject("invalid destination or file extension")
	}
	if o.Strict {
		key := w.s.key(o.Path)
		for _, other := range w.heads {
			if other.ID != h.ID && !other.Deleted && w.s.key(other.Path) == key {
				return reject("destination exists")
			}
		}
	}
	if h.Kind == KindFolder && nested(o.Path, h.Path) && w.origin != nil && nested(o.Path, w.origin.Path) {
		return reject("cannot move a folder into itself")
	}
	p, name := parentPath(o.Path), path.Base(o.Path)
	if w.origin == nil || path.Base(w.origin.Path) != name {
		if w.origin == nil || w.wins(h.NameAt, w.origin.NameAt) {
			h.Name = name
			h.NameAt = w.stamp
		} else {
			w.explain(h.ID, "kept later rename")
		}
	}
	if w.origin == nil || parentPath(w.origin.Path) != p {
		if w.origin == nil || w.wins(h.ParentAt, w.origin.ParentAt) {
			id, err := w.folder(p)
			if err != nil {
				return err
			}
			h.Parent = id
			h.ParentAt = w.stamp
		} else {
			w.explain(h.ID, "kept later move")
		}
	}
	return nil
}

// revive takes an entry and the folders around it out of the trash.
func (w *work) revive(h *item) {
	for h != nil && h.Deleted {
		h = w.touch(h.ID)
		for _, occupant := range w.heads {
			if !occupant.Deleted && w.s.key(occupant.Path) == w.s.key(h.Path) {
				// Restoring an old file is a new claim to an occupied name.
				// Never displace the new occupant merely because the deleted
				// file was originally created earlier.
				h.NameAt = w.stamp
				break
			}
		}
		h.Deleted, h.Unused = false, false
		h.LifeAt = w.stamp
		h = w.heads[h.Parent]
	}
}

// A trashed subtree can share its entire path with another live subtree.
// Follow the published parent IDs, before any moves or revivals in this batch.
func (w *work) descendant(child *item, folder string) bool {
	for parent := w.s.items[child.Parent]; parent != nil; parent = w.s.items[parent.Parent] {
		if parent.ID == folder {
			return true
		}
	}
	return false
}

// life moves an entry to the trash or out of it, for a folder with what was
// trashed together with it.
func (w *work) life(h *item, deleted bool) {
	// Nobody decided to delete an unused file, so any change of it wins.
	if w.origin != nil && !h.Unused && !w.wins(h.LifeAt, w.origin.LifeAt) {
		if h.Deleted != deleted {
			w.explain(h.ID, "kept later deletion or edit")
		}
		return
	}
	previous, group := h.LifeAt, h.TrashGroup
	sameDeletion := func(c *item) bool {
		return c.Deleted && c.LifeAt == previous && c.TrashGroup == group
	}
	if deleted && h.Kind == KindFolder {
		for id, c := range w.heads {
			// A second device deleting the same folder advances only the
			// original deletion group, so it can still be restored together.
			if c.Deleted != h.Deleted || c.Deleted && !sameDeletion(c) || !w.descendant(c, h.ID) {
				continue
			}
			if merge.Later(c.LifeAt, w.stamp) {
				deleted = false
				w.explain(h.ID, "retained folder for a later child edit")
				continue
			}
			n := w.touch(id)
			n.Deleted, n.Unused = true, false
			n.LifeAt = w.stamp
		}
	}
	if !deleted && h.Deleted {
		w.revive(h)
		if h.Kind == KindFolder {
			for id, c := range w.heads {
				if sameDeletion(c) && w.descendant(c, h.ID) {
					w.revive(w.touch(id))
				}
			}
		}
	}
	h.LifeAt = w.stamp
	h.Deleted, h.Unused = deleted, false
}
