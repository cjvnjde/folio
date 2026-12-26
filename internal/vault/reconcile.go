package vault

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"slices"

	"folio/internal/merge"
)

// reconcile takes over what changed in the files. Its errors are about the
// files, so they never say that the change someone waits for was rejected.
func (s *Store) reconcile(full bool) error {
	if err := s.importChanges(full); err != nil {
		return fmt.Errorf("scan the vault: %v", err)
	}
	return nil
}

func (s *Store) importChanges(full bool) error {
	files, err := s.inventory(full)
	if err != nil {
		return err
	}
	if err = s.forgetLeft(); err != nil {
		return err
	}
	return s.takeOver(files)
}

// takeOver makes the entries of the vault what a scan found in the files.
func (s *Store) takeOver(files map[string]diskFile) error {
	initial := s.cursor == 0
	var saved map[string]Portable
	if initial {
		var err error
		if saved, err = s.savedEntries(files); err != nil {
			return err
		}
	}
	// Another program can write or remove a file after the scan read it. Such files
	// wait for the next scan, and this one starts over without them.
	for {
		changing, err := s.importFiles(files, saved)
		if err != nil {
			return err
		}
		if len(changing) == 0 {
			break
		}
		s.allRead = false
		for _, p := range changing {
			s.setAside(files, s.blocked, s.unread, p)
		}
	}
	if initial && s.cursor == 0 {
		if err := s.writeManifest(s.items); err != nil {
			return err
		}
	}
	s.observed = files
	return nil
}

// importFiles changes the entries to what the files are, as one batch. It changes
// nothing if a file is no longer what the scan read, and returns the paths of those.
func (s *Store) importFiles(files map[string]diskFile, saved map[string]Portable) (changing []string, err error) {
	ids, missing := s.identify(files, saved)
	op := Operation{Kind: opKindExternal, OpID: newID(), DeviceID: "external", DeviceSequence: s.cursor + 1, Source: SourceExternal}
	w := s.begin(op, op.OpID)
	for p, f := range files {
		if err = w.importEntry(ids[p], p, ids[parentPath(p)], f); errors.Is(err, errChanging) {
			changing = append(changing, p)
			continue
		} else if err != nil {
			return nil, err
		}
		if entry, ok := saved[p]; ok {
			if err = w.importSaved(w.heads[ids[p]], entry, f.token == entry.Hash); err != nil {
				return nil, err
			}
		}
	}
	if len(changing) > 0 {
		return changing, nil
	}
	for id := range missing {
		h := w.touch(id)
		h.Deleted = true
		h.LifeAt = w.stamp
	}
	return nil, w.publishImport(files)
}

// savedEntries reads what an earlier installation wrote about the files, by
// path. A plain folder of notes doesn't have it. Folders that are only listed
// there join the files.
func (s *Store) savedEntries(files map[string]diskFile) (map[string]Portable, error) {
	var m Manifest
	if err := s.readPortable(ManifestFile, &m); err != nil {
		return nil, err
	}
	used := map[string]bool{}
	saved := map[string]Portable{}
	for _, e := range m.Entries {
		if !ValidID(e.ID) || used[e.ID] || !ValidPath(e.Path) || e.Deleted {
			return nil, errors.New("invalid portable vault manifest")
		}
		used[e.ID] = true
		f, ok := files[e.Path]
		if !ok && e.Kind == KindFolder {
			f, ok = diskFile{kind: KindFolder, token: directory, absent: true}, true
			files[e.Path] = f
		}
		if ok && f.kind == e.Kind {
			saved[e.Path] = e
		}
	}
	return saved, nil
}

func (s *Store) readPortable(p string, out any) error {
	st, err := inspect(s.root, p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !st.Mode().IsRegular() {
		return errors.New("invalid metadata file")
	}
	data, err := s.root.ReadFile(p)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}

// identify finds out which entry each file is, by path. Missing are the entries
// without a file.
//
// Identities match paths first (atomic editor replacement), then renames. Copies
// that nothing tells apart get new IDs; old ones remain recoverable tombstones.
func (s *Store) identify(files map[string]diskFile, saved map[string]Portable) (ids map[string]string, missing map[string]*item) {
	ids = map[string]string{}
	missing = map[string]*item{}
	for id, h := range s.items {
		if h.Deleted {
			continue
		}
		if f, ok := files[h.Path]; ok && f.kind == h.Kind {
			ids[h.Path] = id
		} else {
			missing[id] = h
		}
	}
	for p, e := range saved {
		ids[p] = e.ID
	}
	unclaimed := map[string][]string{} // paths by content
	for p, f := range files {
		if ids[p] == "" {
			unclaimed[f.token] = append(unclaimed[f.token], p)
		}
	}
	for id, p := range s.renamedFiles(files, unclaimed, missing) {
		ids[p] = id
		delete(missing, id)
	}
	for _, p := range unclaimed[directory] {
		if id := s.renamedFolder(files[p], missing); id != "" {
			ids[p] = id
			delete(missing, id)
		}
	}
	for p := range files {
		if ids[p] == "" {
			ids[p] = newID()
		}
	}
	return ids, missing
}

// renamedFiles pairs a missing file with a new one of the same content. Several
// can have that, such as empty notes in a folder that got another name. Then the
// same file on the disk belongs together, and what is left if it is one of each.
func (s *Store) renamedFiles(files map[string]diskFile, unclaimed map[string][]string, missing map[string]*item) map[string]string {
	byHash := map[string][]string{}
	for id, h := range missing {
		if h.Kind != KindFolder {
			byHash[h.Hash] = append(byHash[h.Hash], id)
		}
	}
	paths := map[string]string{}
	for digest, ids := range byHash {
		found := slices.Clone(unclaimed[digest])
		ids = slices.DeleteFunc(ids, func(id string) bool {
			before := s.observed[missing[id].Path]
			i := slices.IndexFunc(found, func(p string) bool { return sameFile(before, files[p]) })
			if i < 0 || files[found[i]].kind != missing[id].Kind {
				return false
			}
			paths[id] = found[i]
			found = slices.Delete(found, i, i+1)
			return true
		})
		if len(ids) == 1 && len(found) == 1 && files[found[0]].kind == missing[ids[0]].Kind {
			paths[ids[0]] = found[0]
		}
	}
	return paths
}

func sameFile(a, b diskFile) bool {
	return a.stat != nil && b.stat != nil && os.SameFile(a.stat, b.stat)
}

// A live directory rename has a stable device/inode pair even if empty.
func (s *Store) renamedFolder(f diskFile, missing map[string]*item) string {
	for id, h := range missing {
		if h.Kind == KindFolder && sameFile(s.observed[h.Path], f) {
			return id
		}
	}
	return ""
}

// importEntry updates the head of an entry from its file, or adds a new one.
func (w *work) importEntry(id, p, parent string, f diskFile) error {
	old := w.s.items[id]
	if old != nil && old.Path == p && diskToken(old) == f.token && old.Parent == parent {
		return nil
	}
	var h *item
	if old == nil {
		h = w.add(id, p, f.kind)
		// The file knows better when somebody last wrote it, unless its clock is wrong.
		if f.stat != nil && f.stat.ModTime().Before(h.EditedAt) {
			h.EditedAt = f.stat.ModTime().UTC()
		}
	} else {
		h = w.touch(id)
	}
	if path.Base(h.Path) != path.Base(p) {
		h.Name = path.Base(p)
		h.NameAt = w.stamp
	}
	if h.Parent != parent {
		h.Parent = parent
		h.ParentAt = w.stamp
	}
	h.Path = p
	h.LifeAt = w.stamp
	if old != nil && diskToken(old) == f.token {
		return nil
	}
	switch f.kind {
	case KindNote:
		return w.importNote(h, f)
	case KindAsset:
		return w.importAsset(h, f)
	}
	return nil
}

func (w *work) importNote(h *item, f diskFile) error {
	data, err := w.s.readNote(h.Path)
	if waits(err) || err == nil && (hash(data) != f.token || !validNote(string(data))) {
		return errChanging
	}
	if err != nil {
		return err
	}
	if err = w.s.saveBlob(f.token, bytes.NewReader(data)); err != nil {
		return err
	}
	if h.Revision == 1 {
		h.Text = string(data)
		return nil
	}
	return w.combine(h, h.Text, string(data))
}

func (w *work) importAsset(h *item, f diskFile) error {
	if _, err := w.s.blobs.Lstat(f.token); errors.Is(err, fs.ErrNotExist) {
		if err = w.s.copyAsset(h.Path, f.token); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	h.Hash = f.token
	h.Size = f.stat.Size()
	h.ContentAt = w.stamp
	return nil
}

// copyAsset keeps the content of a file that is in the vault. The file may be another
// one by now than the one that the scan read: then nothing is kept.
func (s *Store) copyAsset(p, digest string) error {
	file, err := s.root.Open(p)
	if waits(err) {
		return errChanging
	}
	if err != nil {
		return err
	}
	defer file.Close()
	// The last read fails unless all of them together had the hash, so that no other
	// content ever gets its name.
	sum := sha256.New()
	src := io.TeeReader(file, sum)
	return s.saveBlob(digest, readerFunc(func(buf []byte) (int, error) {
		n, err := src.Read(buf)
		if err == io.EOF && fmt.Sprintf("%x", sum.Sum(nil)) != digest {
			err = errChanging
		}
		return n, err
	}))
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(buf []byte) (int, error) { return f(buf) }

// importSaved adds what only the earlier installation knew: when the entry
// changed and its threads. Same tells that nobody changed the file since.
func (w *work) importSaved(h *item, entry Portable, same bool) error {
	if !entry.UpdatedAt.IsZero() && same {
		h.ContentAt.At = entry.UpdatedAt
		h.UpdatedAt = entry.UpdatedAt
		h.EditedAt = entry.UpdatedAt
	}
	if !entry.EditedAt.IsZero() && same {
		h.EditedAt = entry.EditedAt
	}
	if h.Kind != KindNote {
		return nil
	}
	if err := w.s.readPortable(ThreadFile(h.ID), &h.Threads); err != nil {
		return err
	}
	for i := range h.Threads {
		t := &h.Threads[i]
		t.DocumentID = h.ID
		quote, err := merge.Slice(h.Text, t.From, t.To)
		if err == nil && quote == t.Quote && same {
			t.BaseRevision = h.Revision
		} else if t.Status != ThreadStatusResolved {
			t.Status = ThreadStatusDetached
		}
	}
	return nil
}

func (w *work) publishImport(files map[string]diskFile) error {
	var changed []string
	for id, h := range w.heads {
		if w.s.items[id] != h {
			changed = append(changed, id)
		}
	}
	if len(changed) == 0 {
		return nil
	}
	w.b.Op.EntityID = slices.Min(changed)
	w.explain(w.b.Op.EntityID, "external edit (observed time)")
	seen := map[string]string{}
	for p, f := range files {
		if !f.absent {
			seen[p] = f.token
		}
	}
	return w.publish(seen)
}
