package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path"
	"slices"
	"strings"
	"time"

	"folio/internal/merge"
	"github.com/fsnotify/fsnotify"
)

func (s *Store) watch() {
	defer close(s.done)
	ticker := time.NewTicker(45 * time.Second)
	defer ticker.Stop()
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()
	var events <-chan fsnotify.Event
	var failures <-chan error
	if s.watcher != nil {
		events = s.watcher.Events
		failures = s.watcher.Errors
	}
	for {
		full := false
		select {
		case <-s.stop:
			return
		case e, ok := <-events:
			if !ok {
				events = nil
				continue
			}
			p := strings.TrimPrefix(e.Name, s.root.Name()+"/")
			if ValidPath(p) {
				timer.Reset(160 * time.Millisecond)
			}
			continue
		case _, ok := <-failures:
			if !ok {
				failures = nil
				continue
			}
			full = true
		case <-ticker.C:
			full = true
		case <-timer.C:
		}
		s.mu.Lock()
		err := s.finish()
		if err == nil {
			err = s.reconcile(full)
		}
		s.mu.Unlock()
		if err != nil {
			log.Print("vault reconciliation failed; will retry on the next scan")
		}
	}
}

type diskFile struct {
	kind  Kind
	token string
	stat  fs.FileInfo // nil when it can't be read
	// An empty folder of a restored vault: Git doesn't keep those on disk.
	absent bool
}

func (f diskFile) unchanged(st fs.FileInfo) bool {
	return f.stat != nil && os.SameFile(f.stat, st) && st.Size() == f.stat.Size() && st.ModTime() == f.stat.ModTime()
}

// errUntracked marks what stays on disk without being an entry of the vault:
// links, special files and notes that the editor can't open.
var errUntracked = errors.New("not a file of the vault")

func (s *Store) inventory(full bool) (map[string]diskFile, error) {
	files := map[string]diskFile{}
	blocked := map[string]bool{}
	// A file that can't be read is still there. Folio keeps what it knows about
	// it, and doesn't touch one that it doesn't know.
	unreadable := func(p string) {
		delete(files, p)
		blocked[s.key(p)] = true
		for _, h := range s.items {
			if !h.Deleted && (h.Path == p || nested(h.Path, p)) {
				files[h.Path] = diskFile{kind: h.Kind, token: diskToken(h)}
				delete(blocked, s.key(p))
			}
		}
	}
	err := fs.WalkDir(s.root.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err == nil && p != "." && !ValidPath(p) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		var file diskFile
		if err == nil {
			file, err = s.scan(p, d, full)
		}
		switch {
		case errors.Is(err, errUntracked):
			blocked[s.key(p)] = true
			return nil
		case errors.Is(err, fs.ErrPermission) && p != ".":
			unreadable(p)
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		case err != nil:
			return err
		}
		if p != "." {
			files[p] = file
		}
		return nil
	})
	if err == nil {
		s.blocked = blocked
	}
	return files, err
}

func (s *Store) scan(p string, d fs.DirEntry, full bool) (diskFile, error) {
	st, err := d.Info()
	if err != nil {
		return diskFile{}, err
	}
	if st.IsDir() {
		if s.watcher != nil {
			_ = s.watcher.Add(path.Join(s.root.Name(), p))
		}
		return diskFile{kind: KindFolder, token: directory, stat: st}, nil
	}
	if !st.Mode().IsRegular() {
		return diskFile{}, errUntracked
	}
	if prev := s.observed[p]; !full && prev.unchanged(st) {
		return prev, nil
	}
	file := diskFile{kind: fileKind(p), stat: st}
	if file.kind == KindNote {
		// A binary file named .md or a note outside the editor's size budget
		// must not prevent the rest of a plain vault from opening.
		if st.Size() > noteLimit {
			return diskFile{}, errUntracked
		}
		raw, err := s.readNote(p)
		if err != nil {
			return diskFile{}, err
		}
		if !validNote(string(raw)) {
			return diskFile{}, errUntracked
		}
		file.token = hash(raw)
	} else if file.token, err = token(s.root, p); err != nil {
		return diskFile{}, err
	}
	if file.token == "" || file.token == directory {
		return diskFile{}, errors.New("file changed during scan")
	}
	return file, nil
}

// readNote stops reading one byte after the limit, so that a note which grows
// meanwhile is seen as too large.
func (s *Store) readNote(p string) ([]byte, error) {
	file, err := s.root.Open(p)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return io.ReadAll(io.LimitReader(file, noteLimit+1))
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

func (s *Store) importFile(w *work, h *item, f diskFile) error {
	if f.kind == KindFolder {
		return nil
	}
	if f.kind == KindAsset {
		if _, err := s.blobs.Lstat(f.token); errors.Is(err, fs.ErrNotExist) {
			file, err := s.root.Open(h.Path)
			if err != nil {
				return err
			}
			defer file.Close()
			if err = s.saveBlob(f.token, file); err != nil {
				return err
			}
			actual, err := token(s.blobs, f.token)
			if err != nil {
				return err
			}
			if actual != f.token {
				s.blobs.Remove(f.token)
				return errors.New("attachment changed during import")
			}
		} else if err != nil {
			return err
		}
		h.Hash = f.token
		h.Size = f.stat.Size()
		h.ContentAt = w.stamp
		return nil
	}
	data, err := s.readNote(h.Path)
	if err != nil {
		return err
	}
	if hash(data) != f.token || !validNote(string(data)) {
		return errors.New("note changed during import, invalid UTF-8, or larger than 4 MiB")
	}
	if err = s.saveBlob(f.token, bytes.NewReader(data)); err != nil {
		return err
	}
	if h.Revision == 1 {
		h.Text = string(data)
		return nil
	}
	return w.combine(h, h.Text, string(data))
}

// reconcile takes over what changed in the files. Its errors are about the
// files, so they never say that the change someone waits for was rejected.
func (s *Store) reconcile(full bool) error {
	if err := s.importChanges(full); err != nil {
		return fmt.Errorf("scan the vault: %v", err)
	}
	return nil
}

// Imported identities match paths first (atomic editor replacement), then
// unambiguous renames only. Ambiguous copies get new IDs; old ones remain
// recoverable tombstones. A plain directory needs no prior database.
func (s *Store) importChanges(full bool) error {
	files, err := s.inventory(full)
	if err != nil {
		return err
	}
	ids := map[string]string{}
	missing := map[string]*item{}
	for id, h := range s.items {
		if !h.Deleted {
			if f, ok := files[h.Path]; ok && f.kind == h.Kind {
				ids[h.Path] = id
			} else {
				missing[id] = h
			}
		}
	}
	initial := s.cursor == 0
	portableFiles := map[string]portable{}
	if initial {
		var m manifest
		if err = s.readPortable(manifestFile, &m); err != nil {
			return err
		}
		used := map[string]bool{}
		for _, e := range m.Entries {
			if !ValidID(e.ID) || used[e.ID] || !ValidPath(e.Path) || e.Deleted {
				return errors.New("invalid portable vault manifest")
			}
			used[e.ID] = true
			if e.Kind == KindFolder {
				if _, ok := files[e.Path]; !ok {
					files[e.Path] = diskFile{kind: KindFolder, token: directory, absent: true}
				}
			}
			if f, ok := files[e.Path]; ok && f.kind == e.Kind {
				ids[e.Path] = e.ID
				portableFiles[e.Path] = e
			}
		}
	}
	unclaimed := map[string][]string{}
	oldByHash := map[string][]string{}
	for id, h := range missing {
		if h.Kind != KindFolder {
			oldByHash[h.Hash] = append(oldByHash[h.Hash], id)
		}
	}
	for p, f := range files {
		if ids[p] == "" {
			unclaimed[f.token] = append(unclaimed[f.token], p)
		}
	}
	for digest, old := range oldByHash {
		candidates := unclaimed[digest]
		if len(old) != 1 || len(candidates) != 1 {
			continue
		}
		id, p := old[0], candidates[0]
		if files[p].kind != missing[id].Kind {
			continue
		}
		ids[p] = id
		delete(missing, id)
	}
	// A live directory rename has a stable device/inode pair even if empty.
	for _, p := range unclaimed[directory] {
		for id, old := range missing {
			prior := s.observed[old.Path]
			if old.Kind == KindFolder && prior.stat != nil && files[p].stat != nil && os.SameFile(prior.stat, files[p].stat) {
				ids[p] = id
				delete(missing, id)
				break
			}
		}
	}
	for p := range files {
		if ids[p] == "" {
			ids[p] = newID()
		}
	}
	op := Operation{Kind: opKindExternal, OpID: newID(), DeviceID: "external", DeviceSequence: s.cursor + 1, Source: SourceExternal}
	w := s.begin(op, op.OpID)
	seen := map[string]string{}
	for p, f := range files {
		if !f.absent {
			seen[p] = f.token
		}
		id := ids[p]
		old := s.items[id]
		parent := ids[parentPath(p)]
		if old != nil && old.Path == p && diskToken(old) == f.token && old.Parent == parent {
			continue
		}
		var h *item
		if old == nil {
			h = w.add(id, p, f.kind)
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
		if old == nil || diskToken(old) != f.token {
			if err = s.importFile(w, h, f); err != nil {
				return err
			}
		}
		if entry, ok := portableFiles[p]; ok {
			if !entry.UpdatedAt.IsZero() && entry.Hash == f.token {
				h.ContentAt.At = entry.UpdatedAt
				h.UpdatedAt = entry.UpdatedAt
			}
			if h.Kind == KindNote {
				if err = s.readPortable(threadFile(id), &h.Threads); err != nil {
					return err
				}
				for i := range h.Threads {
					t := &h.Threads[i]
					t.DocumentID = id
					q, e := merge.Slice(h.Text, t.From, t.To)
					if e == nil && q == t.Quote && entry.Hash == f.token {
						t.BaseRevision = h.Revision
					} else if t.Status != ThreadStatusResolved {
						t.Status = ThreadStatusDetached
					}
				}
			}
		}
	}
	for id := range missing {
		h := w.touch(id)
		h.Deleted = true
		h.LifeAt = w.stamp
	}
	var changed []string
	for id, h := range w.heads {
		if s.items[id] != h {
			changed = append(changed, id)
		}
	}
	if len(changed) > 0 {
		w.b.Op.EntityID = slices.Min(changed)
		w.explain(w.b.Op.EntityID, "external edit (observed time)")
		if err = w.publish(seen); err != nil {
			return err
		}
	} else if initial {
		if err = s.writeManifest(w.heads); err != nil {
			return err
		}
	}
	s.observed = files
	return nil
}
