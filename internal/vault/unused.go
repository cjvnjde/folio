package vault

import (
	"context"
	"errors"
	"io/fs"
	"maps"
	"path"
	"slices"
	"time"

	"folio/internal/links"
)

// Attachments that nothing mentions go to the trash by themselves. Nobody decided
// that, so they also come back by themselves with the next mention, and stay in
// the trash while a restored version of a note could still need them. Files that
// someone moved to the trash do neither.

// discard moves attachments to the trash that nothing mentions.
func (s *Store) discard(ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	w := s.cleaning(OpKindTrash, ids)
	for _, id := range ids {
		h := w.touch(id)
		h.Deleted, h.Unused, h.LifeAt = true, true, w.stamp
	}
	return w.publish(nil)
}

// returnUsed takes files out of the trash that are in use there, although no note
// mentions them: the original of an edited picture, and what a paper or code names.
// Folio moved them there before it knew that, and a change of a note or a file brings
// back only what that one uses.
func (s *Store) returnUsed(texts *textCheck) error {
	unused := map[string]*item{}
	for id, h := range s.items {
		if h.Deleted && h.Unused {
			unused[id] = h
		}
	}
	if len(unused) == 0 {
		return nil
	}
	same := namesakesOf(pathsWith(s.items, unused))
	var found []string
	for _, h := range s.items {
		if len(unused) == 0 {
			break
		}
		if h.Kind != KindAsset || h.Deleted {
			continue
		}
		used, err := s.usedBy(h, texts)
		if err != nil {
			return err
		}
		for _, id := range used {
			// An original is known by its ID, and not by a name that others can have.
			file := unused[id]
			if file == nil || !canBeEdited(h.Path) && !same.closest(file.Path, h.Path) {
				continue
			}
			delete(unused, id)
			if err := s.checkWrite(file.Path); err == nil {
				found = append(found, id)
			} else if !errors.Is(err, ErrRejected) {
				return err
			}
		}
	}
	if len(found) == 0 {
		return nil
	}
	w := s.cleaning(OpKindRestore, found)
	for _, id := range found {
		w.revive(w.touch(id))
	}
	return w.publish(nil)
}

// usedBy lists the files that an edited picture, a paper or code needs.
func (s *Store) usedBy(h *item, texts *textCheck) ([]string, error) {
	switch {
	case canBeEdited(h.Path):
		id, err := s.originalOf(h.Hash)
		return []string{id}, err
	case namesFiles(h.Path) && !isMarkup(h.Path):
		return texts.in(textKeyOf(h.Path, h.Hash))
	}
	return nil, nil
}

// cleaning begins a change of the daily cleanup.
func (s *Store) cleaning(kind OpKind, ids []string) *work {
	op := Operation{Kind: kind, OpID: newID(), EntityID: slices.Min(ids), DeviceID: "folio", DeviceSequence: s.cursor + 1, Source: SourceCleanup}
	return s.begin(op, op.OpID)
}

// bringBack takes unused files out of the trash that this change mentions: after
// an undo, a restored version or an edit from a device that was offline. It says
// whether there are any.
func (w *work) bringBack() (found bool, err error) {
	unused := map[string]*item{}
	names := newFileNames()
	folder := w.b.Op.RestrictedFolder
	for id, h := range w.heads {
		if h.Deleted && h.Unused && (folder == "" || nested(h.Path, folder)) {
			unused[id] = h
			names.add(id, h.Path)
		}
	}
	if len(unused) == 0 {
		return false, nil
	}
	var changed []*item
	for id, h := range w.heads {
		if h != w.s.items[id] && !h.Deleted {
			changed = append(changed, h)
		}
	}
	var paths map[string]string
	var same namesakes
	for len(changed) > 0 {
		h := changed[0]
		changed = changed[1:]
		text := h.Text
		var named []string
		add := func(id string) {
			if unused[id] != nil && !slices.Contains(named, id) {
				named = append(named, id)
			}
		}
		if h.Kind == KindNote {
			scanNote(names.full, h, add)
		} else if h.Kind == KindAsset && namesFiles(h.Path) {
			if text, err = w.s.scanAttachment(h, names, add); err != nil {
				return found, err
			}
		} else if h.Kind == KindAsset && canBeEdited(h.Path) {
			id, err := w.s.originalOf(h.Hash)
			if err != nil {
				return found, err
			}
			// It is known by its ID, and not by a name that others can have.
			if original := unused[id]; original != nil {
				w.revive(original)
				delete(unused, id)
				found = true
				changed = append(changed, w.heads[id])
			}
		}
		if len(named) == 0 {
			continue
		}
		if paths == nil {
			paths = pathsWith(w.heads, unused)
			same = namesakesOf(paths)
		}
		for _, id := range named {
			// Of several files with this name, only the link can tell which one it is, or
			// in a paper and code the place of the files.
			if h.Kind == KindNote || isMarkup(h.Path) {
				if len(same.of(paths[id])) > 1 && !slices.Contains(links.NewIndex(paths).Files(text, h.Path), id) {
					continue
				}
			} else if !same.closest(paths[id], h.Path) {
				continue
			}
			w.revive(unused[id])
			delete(unused, id)
			found = true
			changed = append(changed, w.heads[id])
		}
	}
	return found, nil
}

// scanAttachment finds the files that an attachment mentions. A file of any size can be
// in the folder, so one that is too long for a note is read in parts. It has no
// text then, and nothing resolves its links. Nothing can resolve them in a paper or code.
func (s *Store) scanAttachment(h *item, names fileNames, found func(id string)) (text string, err error) {
	if h.Size > MaxNoteBytes || !isMarkup(h.Path) {
		return "", s.findNames(textKeyOf(h.Path, h.Hash), names, found)
	}
	data, err := s.blobs.ReadFile(h.Hash)
	if err != nil {
		return "", err
	}
	text = string(data)
	names.full.Scan(text, found)
	return text, nil
}

// pathsWith are the paths of all files, and of these ones in the trash.
func pathsWith(heads, trashed map[string]*item) map[string]string {
	paths := pathsFor(heads)
	for id, h := range trashed {
		paths[id] = h.Path
	}
	return paths
}

// linksOf returns the text of an earlier version with links to where its files
// are now, and takes those out of the trash that went there unused.
func (w *work) linksOf(r *item, cursor int64) (string, error) {
	folder := w.b.Op.RestrictedFolder
	paths := maps.Clone(w.s.index.paths)
	for id, h := range w.heads {
		if h.Deleted && h.Unused && (folder == "" || nested(h.Path, folder)) {
			paths[id] = h.Path
		}
	}
	before, err := w.historyPaths(cursor, paths)
	if err != nil {
		return "", err
	}
	before[r.ID] = r.Path
	then := links.NewIndex(before)
	for _, id := range then.Files(r.Text, r.Path) {
		if h := w.heads[id]; h != nil && h.Deleted && h.Unused && (folder == "" || nested(h.Path, folder)) {
			w.revive(h)
		}
	}
	return then.Rewrite(r.Text, r.Path, w.heads[r.ID].Path, links.NewIndex(pathsFor(w.heads))), nil
}

// versionCheck finds the unused files in the trash that an earlier version of a
// note, or of a page in another format, still mentions.
type versionCheck struct {
	*Store
	files, expired map[string]bool // what is due: the unused files, and everything else
	names          fileNames
	mentioned      map[string]bool
	cursor         int64            // the last revision that was read
	seen           map[textKey]bool // what was read
}

func (s *Store) versionsOf(now time.Time) (*versionCheck, error) {
	v := &versionCheck{Store: s, files: map[string]bool{}, expired: map[string]bool{}, names: newFileNames(), mentioned: map[string]bool{}, seen: map[textKey]bool{}}
	s.mu.RLock()
	defer s.mu.RUnlock()
	due, err := s.due(now)
	if err != nil {
		return nil, err
	}
	for _, h := range due {
		if h.Deleted && h.Unused {
			v.files[h.ID] = true
			v.names.add(h.ID, h.Path)
		} else if h.Deleted {
			v.expired[h.ID] = true
		}
	}
	if len(v.files) == 0 {
		return v, nil
	}
	return v, s.formerNames(v.files, v.names.add)
}

// read looks through the versions that it hasn't seen yet.
func (v *versionCheck) read(ctx context.Context) error {
	if len(v.files) == 0 {
		return nil
	}
	versions, err := v.unread()
	if err != nil {
		return err
	}
	for _, r := range versions {
		if len(v.mentioned) == len(v.files) {
			break
		}
		if err = v.canceled(ctx); err != nil {
			return err
		}
		if err = v.scan(r); err != nil {
			return err
		}
	}
	return nil
}

func (v *versionCheck) unread() (out []textKey, err error) {
	rows, err := v.db.Query(`SELECT cursor,id,json_extract(CAST(head AS TEXT),'$.kind'),json_extract(CAST(head AS TEXT),'$.path'),
		coalesce(json_extract(CAST(head AS TEXT),'$.hash'),''),alternative FROM vault_revisions WHERE cursor>? ORDER BY cursor`, v.cursor)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, p, content, alternative string
		var kind Kind
		if err = rows.Scan(&v.cursor, &id, &kind, &p, &content, &alternative); err != nil {
			return nil, err
		}
		if v.expired[id] || v.files[id] || kind == KindFolder || kind == KindAsset && !namesFiles(p) {
			continue
		}
		for _, digest := range []string{content, alternative} {
			if c := textKeyOf(p, digest); digest != "" && !v.seen[c] {
				v.seen[c] = true
				out = append(out, c)
			}
		}
	}
	return out, rows.Err()
}

func (v *versionCheck) scan(c textKey) error {
	err := v.findNames(c, v.names, func(id string) {
		if v.files[id] {
			v.mentioned[id] = true
		}
	})
	if errors.Is(err, fs.ErrNotExist) {
		return nil // someone cleared the trash meanwhile
	}
	return err
}

// formerNames adds the names that some files had before. Moves don't rewrite
// earlier versions, the notes in the trash, code and HTML files.
func (s *Store) formerNames(files map[string]bool, add func(id, p string)) error {
	rows, err := s.db.Query(`SELECT DISTINCT id,path FROM vault_paths WHERE path<>'' AND id IN (SELECT id FROM vault_retention)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, p string
		if err := rows.Scan(&id, &p); err != nil {
			return err
		}
		if files[id] && path.Base(s.items[id].Path) != path.Base(p) {
			add(id, p)
		}
	}
	return rows.Err()
}

// scanNote finds the files that a note or its comments mention.
func scanNote(names links.Mentions, h *item, found func(id string)) {
	names.Scan(h.Text, found)
	for _, thread := range h.Threads {
		names.Scan(thread.Quote, found)
		for _, message := range thread.Messages {
			names.Scan(message.Text, found)
		}
	}
}

// withoutPage tells whether a file is the icon of a page that is deleted for good.
func (s *Store) withoutPage(p string, expired map[string]bool) (bool, error) {
	page := iconPage(p)
	if page == "" || expired[page] {
		return page != "", nil
	}
	return s.Purged(page)
}
