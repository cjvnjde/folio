package vault

import (
	"bytes"
	"database/sql"
	"errors"
	"maps"
	"path"
	"strings"

	"folio/internal/links"
	"folio/internal/sheet"
)

// rewriteMoves changes the links of other notes along with the files that this
// change moves.
func (w *work) rewriteMoves(external bool) error {
	affected := map[string]bool{}
	// A newly introduced basename can shadow a previously unique short
	// link even when neither the original destination nor the source moved.
	names := map[string]bool{}
	for id, h := range w.heads {
		old := w.s.items[id]
		if h.Kind != KindFolder && !h.Deleted && (old == nil || old.Deleted || old.Path != h.Path) {
			name := links.Form(path.Base(h.Path))
			names[name], names[name+".md"], names[strings.TrimSuffix(name, ".md")] = true, true, true
		}
		if old == nil || h.Deleted || old.Path == h.Path {
			continue
		}
		if h.Kind == KindNote && !w.restored(id) {
			affected[id] = true
		}
		for src := range w.s.index.inbound[id] {
			affected[src] = true
		}
	}
	if len(names) > 0 {
		for id, sources := range w.s.index.inbound {
			if names[links.Form(path.Base(w.s.index.paths[id]))] {
				for src := range sources {
					affected[src] = true
				}
			}
		}
	}
	after := links.NewIndex(pathsFor(w.heads))
	if err := w.relinkSheets(after, external); err != nil || len(affected) == 0 {
		return err
	}
	for id := range affected {
		h := w.heads[id]
		if h == nil || h.Deleted {
			continue
		}
		// The files have moved already, so nothing may keep their new places from
		// being taken over. A note stays as it is when Folio can't read its file, which
		// it doesn't write to then, or can't write it, and when the new links would
		// make it too long.
		if external && w.s.unread[h.Path] {
			continue
		}
		changes := w.s.index.links.Changes(h.Text, w.s.items[id].Path, h.Path, after)
		if external && !validNote(links.Apply(h.Text, changes)) {
			continue
		}
		if len(changes) > 0 {
			if external {
				if err := w.s.checkWrite(h.Path); errors.Is(err, ErrRejected) {
					continue
				} else if err != nil {
					return err
				}
			}
			if old := w.s.items[id]; h.Text == old.Text {
				w.corrected[id] = true
			}
			if err := w.relink(w.touch(id), changes); err != nil {
				return err
			}
		}
	}
	return nil
}

// relinkSheets changes the links in sheets, when a file has another path. There are few of
// them, so nothing keeps track of where they lead.
func (w *work) relinkSheets(after *links.Index, external bool) error {
	moved := false
	var sheets []string
	for id, h := range w.heads {
		old := w.s.items[id]
		moved = moved || h != old && old != nil && !h.Deleted && !old.Deleted && h.Kind != KindFolder && old.Path != h.Path
		// One that this change writes is as its writer wants it.
		if old != nil && !h.Deleted && !old.Deleted && h.Kind == KindAsset && sheet.Is(h.Path) && h.Hash == old.Hash && h.Size <= MaxNoteBytes {
			sheets = append(sheets, id)
		}
	}
	if !moved {
		return nil
	}
	for _, id := range sheets {
		h := w.heads[id]
		if external && w.s.unread[h.Path] {
			continue
		}
		data, err := w.s.blobs.ReadFile(h.Hash)
		if err != nil {
			return err
		}
		if data = sheet.Relink(data, w.s.index.links, after, w.s.items[id].Path, h.Path); data == nil {
			continue
		}
		if external {
			if err := w.s.checkWrite(h.Path); errors.Is(err, ErrRejected) {
				continue
			} else if err != nil {
				return err
			}
		}
		digest := hash(data)
		if err := w.s.saveBlob(digest, bytes.NewReader(data)); err != nil {
			return err
		}
		w.corrected[id] = true
		h = w.touch(id)
		h.Hash, h.Size = digest, int64(len(data))
	}
	return nil
}

// relink corrects links of a note. Their words change in the passages of the threads
// too, and in the places of the sizes, which would lose their blocks otherwise.
func (w *work) relink(h *item, changes []links.Change) error {
	before, threads := h.Text, h.Threads
	if err := w.combine(h, before, links.Apply(before, changes)); err != nil {
		return err
	}
	h.Threads = followLinks(threads, before, h.Text, changes, h.Revision)
	return w.moveSizes(h.ID, before, changes)
}

// restored tells whether a note comes back from the trash with the text that it had.
func (w *work) restored(id string) bool {
	old, h := w.s.items[id], w.heads[id]
	return old != nil && old.Deleted && !h.Deleted && h.Kind == KindNote && h.Text == old.Text
}

// relinkTrashed changes the links of a note in the trash before something is merged
// into it that knows the files as they are now.
func (w *work) relinkTrashed(h *item) error {
	before, err := w.trashedPaths(h.ID)
	if err != nil {
		return err
	}
	before[h.ID] = h.Path
	written := h.ContentAt
	err = w.relink(h, links.NewIndex(before).Changes(h.Text, h.Path, h.Path, w.s.index.links))
	// The edit is compared with who wrote the text.
	h.ContentAt = written
	return err
}

// relinkRestored changes the links of notes that come back from the trash, or get
// another revision there. Nobody kept them up to date, while the files that they lead
// to moved.
func (w *work) relinkRestored() error {
	var ids []string
	back := map[string]string{} // everything that comes back, with its path in the trash
	for id, h := range w.heads {
		old := w.s.items[id]
		if old == nil || old == h || !old.Deleted || h.Kind == KindFolder {
			continue
		}
		if !h.Deleted {
			back[id] = old.Path
		}
		if h.Kind == KindNote && h.Text == old.Text {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	now := pathsFor(w.heads)
	after := links.NewIndex(now)
	// Notes that went to the trash together knew the same paths.
	var known map[string]string
	var then *links.Index
	for _, id := range ids {
		old := w.s.items[id]
		before, err := w.trashedPaths(id)
		if err != nil {
			return err
		}
		maps.Copy(before, back)
		if maps.Equal(before, now) {
			continue
		}
		if then == nil || !maps.Equal(before, known) {
			known, then = before, links.NewIndex(before)
		}
		changes := then.Changes(old.Text, old.Path, w.heads[id].Path, after)
		if len(changes) == 0 {
			continue
		}
		w.corrected[id] = true
		if err := w.relink(w.touch(id), changes); err != nil {
			return err
		}
	}
	return nil
}

// trashedPaths are the files as a note in the trash knew them.
func (w *work) trashedPaths(id string) (map[string]string, error) {
	_, cursor, err := w.s.revision(id, w.s.items[id].Revision)
	if err != nil {
		return nil, err
	}
	return w.historyPaths(cursor, maps.Clone(w.s.index.paths))
}

// repairOffline changes the links of a text that was written before files moved
// to where the files are now. Base is the text that the client started from.
func (w *work) repairOffline(h *item, base, incoming string) (string, string, error) {
	if !strings.ContainsAny(incoming, "[!<") && !strings.ContainsAny(base, "[!<") {
		return base, incoming, nil
	}
	old, source, err := w.offlineIndex(h)
	if err != nil || old == nil {
		return base, incoming, err
	}
	repair := func(text string) string { return old.Rewrite(text, source, h.Path, w.s.index.links) }
	return repair(base), repair(incoming), nil
}

// repairPassage is repairOffline for the passage of a thread. It returns the text that
// the passage is in then.
func (w *work) repairPassage(h *item, t *Thread, base string) (string, error) {
	if !strings.ContainsAny(t.Quote, "[!<") {
		return base, nil
	}
	old, source, err := w.offlineIndex(h)
	if err != nil || old == nil {
		return base, err
	}
	changes := old.Changes(base, source, h.Path, w.s.index.links)
	text := links.Apply(base, changes)
	followLink(t, base, text, changes, h.Revision)
	return text, nil
}

// offlineIndex has the files as the client knew them, and source is where the note was
// for it. It is nil when nothing has moved since.
func (w *work) offlineIndex(h *item) (old *links.Index, source string, err error) {
	source = w.b.SubmittedPath
	if source == "" {
		source = h.Path
	}
	before, err := w.offlinePaths()
	if err != nil {
		return nil, "", err
	}
	if err = w.dropReused(before); err != nil {
		return nil, "", err
	}
	before[h.ID] = source
	if err = w.addUploads(before); err != nil {
		return nil, "", err
	}
	if maps.Equal(before, w.s.index.paths) {
		return nil, "", nil
	}
	if !ValidPath(source) {
		return nil, "", reject("invalid source path")
	}
	return links.NewIndex(before), source, nil
}

// offlinePaths reconstructs what an offline editor could resolve, without
// retaining a full copy of the path manifest at every revision. It preserves
// current paths too for files added since, particularly just-uploaded attachments.
func (w *work) offlinePaths() (map[string]string, error) {
	return w.pathsAt(w.seen, maps.Clone(w.s.index.paths))
}

// dropReused leaves out the former path of a file when another one has it now, and the
// client knew that: it made that change itself, or is one that looks at the files as
// they are now. A link that it writes there means the other file, also when only the
// links.Form of the two paths is the same.
func (w *work) dropReused(before map[string]string) error {
	former := map[string]string{} // files by the path that they no longer have
	for id, p := range before {
		if p != w.s.index.paths[id] {
			former[links.Form(p)] = id
		}
	}
	if len(former) == 0 {
		return nil
	}
	for id, p := range w.s.index.paths {
		old := former[links.Form(p)]
		// Two files with one path are ambiguous already.
		if old == "" || old == id || before[id] == p && before[old] == p {
			continue
		}
		known := w.b.Op.Strict
		if !known {
			err := w.s.db.QueryRow(`SELECT r.actor=? FROM vault_paths p JOIN vault_revisions r ON r.cursor=p.cursor
				WHERE p.id=? AND p.cursor>? ORDER BY p.cursor DESC LIMIT 1`, w.b.Op.DeviceID, id, w.seen).Scan(&known)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		if known {
			before[old] = w.s.index.paths[old]
		}
	}
	return nil
}

// pathsAt changes some paths to what they were at an earlier cursor.
func (w *work) pathsAt(cursor int64, paths map[string]string) (map[string]string, error) {
	if cursor <= 0 || cursor >= w.s.cursor {
		return paths, nil
	}
	rows, err := w.s.db.Query(`SELECT p.id,p.path FROM vault_paths p WHERE p.cursor=(SELECT max(x.cursor) FROM vault_paths x WHERE x.id=p.id AND x.cursor<=?) AND p.id IN (SELECT id FROM vault_paths WHERE cursor>?)`, cursor, cursor)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, p string
		if err = rows.Scan(&id, &p); err != nil {
			return nil, err
		}
		if p != "" && paths[id] != "" {
			paths[id] = p
		}
	}
	return paths, rows.Err()
}

// historyPaths is pathsAt for a text from the history. It leaves out the files that
// came later: one of them can have the name now of a file that moved since.
func (w *work) historyPaths(cursor int64, paths map[string]string) (map[string]string, error) {
	paths, err := w.pathsAt(cursor, paths)
	if err != nil {
		return nil, err
	}
	rows, err := w.s.db.Query(`SELECT id FROM vault_paths WHERE cursor>?1 AND id NOT IN (SELECT id FROM vault_paths WHERE cursor<=?1)`, cursor)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		delete(paths, id)
	}
	return paths, rows.Err()
}

// uploadsOf lists where a device wanted its files to be since a cursor, and where each
// one was then. The index device_operations answers the first part by itself, so the
// operations of other devices, earlier ones and those on notes cost next to nothing: a
// new note of a client that doesn't say what it had seen looks at everything that its
// device ever sent.
const uploadsOf = `SELECT r.id,o.submitted_path,json_extract(CAST(r.head AS TEXT),'$.path')
	FROM vault_operations o JOIN vault_revisions r ON o.cursor=r.cursor
	WHERE o.device=? AND o.cursor>? AND o.submitted_path<>'' AND o.submitted_path NOT LIKE '%.md'
	ORDER BY o.cursor`

// addUploads gives attachments from this device the paths that it asked for.
// A colliding upload may have received a suffix while its dependent note was
// queued. Prefer that device's actual blob, not another device's attachment
// which happened to win the spelling.
func (w *work) addUploads(paths map[string]string) error {
	if w.b.Op.DeviceID == "assistant" {
		// Its answers know the names that their pictures got, and one of them must not
		// get the picture of another.
		return nil
	}
	rows, err := w.s.db.Query(uploadsOf, w.b.Op.DeviceID, w.seen)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, submitted, saved string
		if err = rows.Scan(&id, &submitted, &saved); err != nil {
			return err
		}
		h := w.heads[id]
		if h == nil || h.Kind != KindAsset || h.Deleted || h.Path == submitted {
			continue
		}
		var others []string
		taken := false // also by a name that only looks the same
		for other, p := range paths {
			if other == id {
				continue
			}
			if p == submitted {
				others = append(others, other)
			}
			taken = taken || links.Form(p) == links.Form(submitted)
		}
		if saved == submitted && taken {
			continue // there was no collision, so the name belongs to a later file
		}
		for _, other := range others {
			delete(paths, other)
		}
		paths[id] = submitted
	}
	return rows.Err()
}
