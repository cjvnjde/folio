package vault

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path"
	"slices"
	"strings"
	"syscall"
	"time"
)

const (
	directory = "/"
	// The names of files that are not complete yet start with this.
	temporary = ".folio-"
	// The IDs of changes that follow from another one start with this.
	implicitOp = "implicit:"
)

// What a vault says about its files to another installation and to the Git backup,
// which both read it: the entries in ManifestFile, and the comments of a note in its
// ThreadFile.
const (
	ManifestFile    = ".workspace/manifest.json"
	ManifestVersion = 1
	ThreadDir       = ".workspace/threads/"
)

// Portable is an entry as the manifest has it.
type Portable struct {
	Entry
	UpdatedAt time.Time `json:"updatedAt"`
}

// Manifest is the content of ManifestFile.
type Manifest struct {
	Version int        `json:"version"`
	Entries []Portable `json:"entries"`
}

// ThreadFile is where the comments of a note are.
func ThreadFile(id string) string { return ThreadDir + id + ".json" }

type change struct {
	Head                 *item
	Summary, Alternative string
}

// Tokens are content hashes, "/" for directories, or empty for absence. A
// replay can therefore distinguish a not-yet-applied write from an already
// completed one and from an unrelated out-of-band edit.
type delta struct{ Path, Before, After string }

func (d delta) changesKind() bool {
	return d.Before != "" && d.After != "" && (d.Before == directory) != (d.After == directory)
}

type batch struct {
	prepared                               map[string]*item // only available before a restart
	left                                   []string         // the folders that stayed on disk: see left.go
	Op                                     Operation
	UploadAlias                            string
	Source                                 Source
	Digest, Submitted, Base, SubmittedPath string
	At, Received                           time.Time
	Estimated                              bool
	Changes                                []change
	Purge                                  []string `json:",omitempty"`
	Disk                                   []delta
}

func syncDir(r *os.Root, dir string) error {
	f, err := r.Open(dir)
	if err != nil {
		return err
	}
	defer f.Close()
	err = f.Sync()
	if errors.Is(err, syscall.EINVAL) || errors.Is(err, syscall.ENOTSUP) {
		return nil
	}
	return err
}
func ensureDir(r *os.Root, p string) error {
	st, err := r.Lstat(p)
	if errors.Is(err, fs.ErrNotExist) {
		if err = r.Mkdir(p, 0700); err != nil {
			return err
		}
		return syncDir(r, path.Dir(p))
	}
	if err != nil {
		return err
	}
	if !st.IsDir() {
		return errors.New("expected a real directory")
	}
	return nil
}

// os.Root confines even concurrent path changes. In addition, forbid symlinks
// inside the root, including indirect aliases into .git or .workspace.
func inspect(r *os.Root, p string) (fs.FileInfo, error) {
	for i := range p {
		if p[i] == '/' {
			st, err := r.Lstat(p[:i])
			if err != nil {
				return nil, err
			}
			if st.Mode().IsRegular() {
				// Descendants of a file are absent (including when replaying
				// the removal of a folder that has become a regular file).
				return nil, fs.ErrNotExist
			}
			if !st.IsDir() {
				return nil, errors.New("unsafe parent directory")
			}
		}
	}
	st, err := r.Lstat(p)
	if err != nil {
		return nil, err
	}
	if !st.IsDir() && !st.Mode().IsRegular() {
		return nil, errors.New("not a regular file or directory")
	}
	return st, nil
}

func token(r *os.Root, p string) (string, error) {
	st, err := inspect(r, p)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if st.IsDir() {
		return directory, nil
	}
	f, err := r.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err = io.Copy(h, f); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func atomicFile(r *os.Root, p string, src io.Reader, replace bool) error {
	dir := path.Dir(p)
	tmp := path.Join(dir, temporary+newID())
	f, err := r.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer r.Remove(tmp)
	if _, err = io.Copy(f, src); err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	if replace {
		err = r.Rename(tmp, p)
	} else {
		// Install-if-absent, without overwriting a file created after validation.
		if err = r.Link(tmp, p); err == nil {
			err = r.Remove(tmp)
		}
	}
	if err != nil {
		return err
	}
	return syncDir(r, dir)
}
func (s *Store) saveBlob(digest string, src io.Reader) error {
	if _, err := s.blobs.Lstat(digest); err == nil {
		return nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return atomicFile(s.blobs, digest, src, false)
}
func (s *Store) saveText(text string) (string, error) {
	digest := hash([]byte(text))
	return digest, s.saveBlob(digest, strings.NewReader(text))
}
func (s *Store) writeJSON(p string, v any) error {
	buf, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	if st, err := inspect(s.root, p); err == nil {
		if st.IsDir() {
			return errors.New("metadata path occupied")
		}
		if st.Size() == int64(len(buf)) {
			old, e := s.root.ReadFile(p)
			if e != nil {
				return e
			}
			if bytes.Equal(old, buf) {
				return nil
			}
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return atomicFile(s.root, p, bytes.NewReader(buf), true)
}
func (s *Store) writeManifest(heads map[string]*item) error {
	m := Manifest{Version: ManifestVersion, Entries: make([]Portable, 0, len(heads))}
	for _, h := range heads {
		if !h.Deleted {
			m.Entries = append(m.Entries, Portable{h.Entry, h.UpdatedAt})
		}
	}
	slices.SortFunc(m.Entries, func(a, b Portable) int { return strings.Compare(a.Path, b.Path) })
	return s.writeJSON(ManifestFile, m)
}
func (s *Store) writeThreads(h *item) error {
	if h.Kind != KindNote {
		return nil
	}
	p := ThreadFile(h.ID)
	if h.Deleted || len(h.Threads) == 0 {
		if old := s.items[h.ID]; !h.Deleted && (old == nil || len(old.Threads) == 0) {
			return nil
		}
		if _, err := inspect(s.root, p); errors.Is(err, fs.ErrNotExist) {
			return nil
		} else if err != nil {
			return err
		}
		if err := s.root.Remove(p); err != nil {
			return err
		}
		return syncDir(s.root, path.Dir(p))
	}
	return s.writeJSON(p, h.Threads)
}

// negligible tells whether a file is only what Finder or an interrupted save left in
// a folder.
func negligible(name string) bool {
	return name == ".DS_Store" || strings.HasPrefix(name, temporary)
}

// remove deletes a file or an empty folder, also with negligible files in it.
func remove(r *os.Root, p string) error {
	err := r.Remove(p)
	if !errors.Is(err, fs.ErrExist) {
		return err
	}
	entries, readErr := fs.ReadDir(r.FS(), p)
	if readErr != nil {
		return readErr
	}
	for _, e := range entries {
		if !negligible(e.Name()) {
			return err
		}
		if err := r.Remove(path.Join(p, e.Name())); err != nil {
			return err
		}
	}
	return r.Remove(p)
}

// checkWrite makes sure that these files and folders can be changed, added or
// removed. Folio can read what another user copied into the vault, but often not
// write there.
func (s *Store) checkWrite(paths ...string) error {
	denied := func(p string) error {
		return reject(fmt.Sprintf("the server has no permission to change %q", p))
	}
	checked := map[string]bool{}
	for _, p := range paths {
		// A file can also be locked by itself, for example in Finder.
		if f, err := s.root.OpenFile(p, os.O_WRONLY, 0); err == nil {
			f.Close()
		} else if errors.Is(err, syscall.EPERM) {
			return denied(p)
		}
		dir := path.Dir(p)
		if checked[dir] {
			continue
		}
		checked[dir] = true
		tmp := path.Join(dir, temporary+newID())
		f, err := s.root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		switch {
		case errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR):
			continue // the folder comes with the same change
		case errors.Is(err, fs.ErrPermission) || errors.Is(err, syscall.EROFS):
			return denied(p)
		case err != nil:
			return err
		}
		if err = errors.Join(f.Close(), s.root.Remove(tmp)); err != nil {
			return err
		}
	}
	return nil
}

// checkDisk makes sure that the files are what the change expects and that the
// new ones can be written. This has to happen before the change is in the journal:
// nothing else can be saved until that is done, and the vault doesn't open.
func (s *Store) checkDisk(disk []delta) error {
	removed := map[string]string{}
	paths := make([]string, len(disk))
	for i, d := range disk {
		paths[i] = d.Path
		if d.After == "" {
			removed[s.key(d.Path)] = d.Before
		}
	}
	for _, d := range disk {
		actual, err := token(s.root, d.Path)
		if errors.Is(err, fs.ErrPermission) {
			return reject(fmt.Sprintf("the server has no permission to read %q", d.Path))
		}
		if err != nil {
			return err
		}
		before := d.Before
		if before == "" {
			// Where case doesn't matter, the new spelling of a name is already
			// there: it is the file that this change renames.
			before = removed[s.key(d.Path)]
			if err = s.checkName(path.Base(d.Path)); err != nil {
				return err
			}
		}
		if before == "" && d.After == directory && actual == directory && s.isLeft(d.Path) {
			continue // the new folder takes the place of one that stayed on disk
		}
		if actual != before && s.noText[d.Path] {
			return reject(fmt.Sprintf("the file %q on the server is %v", d.Path, errNoText))
		}
		if actual != before {
			return errDiskChanged
		}
	}
	return s.checkWrite(paths...)
}

// applyDisk writes the files of a batch. It can run again after a crash: a file
// that is neither as before nor as after the change stays as it is.
//
// Obsolete files go before their directories. Creation runs in the opposite
// direction.
func (s *Store) applyDisk(b *batch) error {
	b.left = nil
	for _, d := range slices.Backward(b.Disk) {
		if d.After == "" || d.changesKind() {
			stays, err := s.removeOld(d)
			if err != nil {
				return err
			}
			if stays && d.After == "" {
				b.left = append(b.left, d.Path)
			}
		}
	}
	for _, d := range b.Disk {
		if d.After == directory {
			if err := s.renameLeft(b, d.Path); err != nil {
				return err
			}
		}
		if d.After != "" {
			if err := s.writeNew(d); err != nil {
				return err
			}
		}
	}
	return nil
}

// renameLeft gives a folder that stayed the name of the new one that takes its place,
// on a disk where names that differ only in case are the same. The next scan would
// otherwise find the old name, and take it for another folder.
func (s *Store) renameLeft(b *batch, p string) error {
	old := s.left[s.key(p)]
	b.left = slices.DeleteFunc(b.left, func(left string) bool {
		if s.key(left) != s.key(p) {
			return false
		}
		old = left
		return true
	})
	// The folders around it have their new names by now.
	if old == "" || path.Base(old) == path.Base(p) {
		return nil
	}
	old = path.Join(path.Dir(p), path.Base(old))
	if now, err := token(s.root, old); err != nil || now != directory {
		return err
	}
	if err := s.root.Rename(old, p); errors.Is(err, fs.ErrExist) {
		return nil // not the same folder after all
	} else if err != nil {
		return err
	}
	return syncDir(s.root, path.Dir(p))
}

// removeOld removes what a change replaces. Stays tells of a folder that is still
// there, because it holds files that Folio doesn't track or may not remove.
func (s *Store) removeOld(d delta) (stays bool, err error) {
	now, err := token(s.root, d.Path)
	if err != nil || now != d.Before {
		return false, err
	}
	err = remove(s.root, d.Path)
	if errors.Is(err, fs.ErrExist) || d.Before == directory && errors.Is(err, fs.ErrPermission) {
		return true, nil
	} else if err != nil {
		return false, err
	}
	return false, syncDir(s.root, path.Dir(d.Path))
}

func (s *Store) writeNew(d delta) error {
	now, err := token(s.root, d.Path)
	if err != nil {
		return err
	}
	if now == d.After || now != d.Before && !(d.changesKind() && now == "") {
		return nil
	}
	if parent, err := token(s.root, path.Dir(d.Path)); err != nil {
		return err
	} else if parent != directory {
		return nil // someone removed the folder since the change was journaled
	}
	if d.After == directory {
		return ensureDir(s.root, d.Path)
	}
	if now == directory {
		return nil // that folder stayed
	}
	f, err := s.blobs.Open(d.After)
	if err != nil {
		return err
	}
	defer f.Close()
	return atomicFile(s.root, d.Path, f, d.Before != "")
}

func (s *Store) commit(b *batch) error {
	// All referenced objects have been synced before the durable roll-forward
	// record. No API can see new heads until finalize commits the entire batch.
	payload, err := json.Marshal(b)
	if err != nil {
		return err
	}
	if _, err = s.db.Exec(`INSERT INTO vault_journal VALUES(1,?)`, payload); err != nil {
		return err
	}
	s.pending = b
	return s.finish()
}
func (s *Store) finish() error {
	b := s.pending
	if b == nil {
		return nil
	}
	if err := s.applyDisk(b); err != nil {
		return err
	}
	next := b.prepared
	if next == nil {
		next = maps.Clone(s.items)
	}
	rebuild := len(b.Purge) != 0
	for _, id := range b.Purge {
		// Older vaults may still have a sidecar from a removed last comment.
		if err := s.writeThreads(s.items[id]); err != nil {
			return err
		}
		delete(next, id)
	}
	for _, ch := range b.Changes {
		h := ch.Head
		old := s.items[h.ID]
		next[h.ID] = h
		if old == nil || old.Path != h.Path || old.Deleted != h.Deleted {
			rebuild = true
		}
		if err := s.writeThreads(h); err != nil {
			return err
		}
	}
	if err := s.writeManifest(next); err != nil {
		return err
	}
	if err := s.finalize(b); err != nil {
		return err
	}
	for _, p := range b.left {
		s.left[s.key(p)] = p
	}
	s.items = next
	s.cursor += int64(len(b.Changes))
	if len(b.Purge) != 0 {
		s.cursor++
		s.purgeCursor = s.cursor
	}
	s.pending = nil
	if rebuild {
		s.index = newIndex(s.items, s.index)
	} else {
		for _, ch := range b.Changes {
			s.index.update(ch.Head)
		}
	}
	for ch := range s.subscribers {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
	return nil
}
func (s *Store) finalize(b *batch) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if len(b.Purge) != 0 {
		err = purgeRecords(tx, b.Purge, s.cursor+1)
	} else {
		err = s.recordChanges(tx, b)
	}
	if err != nil {
		return err
	}
	if err = recordLeft(tx, b.left); err != nil {
		return err
	}
	if _, err = tx.Exec(`DELETE FROM vault_journal`); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) recordChanges(tx *sql.Tx, b *batch) error {
	c := s.cursor
	for i, ch := range b.Changes {
		h := ch.Head
		c++
		opID := b.Op.OpID
		if i != len(b.Changes)-1 {
			opID = fmt.Sprint(implicitOp, c)
		}
		buf, err := json.Marshal(h)
		if err != nil {
			return err
		}
		_, err = tx.Exec(`INSERT INTO vault_revisions VALUES(?,?,?,?,?,?,?,?,?,?)`, c, h.ID, h.Revision, opID, buf, b.Op.DeviceID, b.Source, b.At.Format(time.RFC3339Nano), ch.Summary, ch.Alternative)
		if err != nil {
			return err
		}
		old := s.items[h.ID]
		if old != nil && len(old.State) > 0 {
			if _, err = tx.Exec(`UPDATE vault_revisions SET head=`+withoutState+` WHERE id=? AND revision=?`, h.ID, old.Revision); err != nil {
				return err
			}
		}
		if err = retain(tx, old, h, b.Received); err != nil {
			return err
		}
		if old == nil || old.Path != h.Path || old.Deleted != h.Deleted {
			p := h.Path
			if h.Deleted {
				p = ""
			}
			if _, err = tx.Exec(`INSERT INTO vault_paths VALUES(?,?,?)`, h.ID, c, p); err != nil {
				return err
			}
		}
	}
	if b.UploadAlias != "" {
		if _, err := tx.Exec(`INSERT INTO vault_upload_aliases VALUES(?,?,?)`, b.Op.DeviceID, b.UploadAlias, b.Op.EntityID); err != nil {
			return err
		}
	}
	request, err := json.Marshal(b.Op)
	if err != nil {
		return err
	}
	_, err = tx.Exec(`INSERT INTO vault_operations VALUES(?,?,?,?,?,?,?,?,?,?)`, b.Op.OpID, b.Digest, c, b.Received.Format(time.RFC3339Nano), request, b.Submitted, b.Base, b.SubmittedPath, b.Op.DeviceID, b.Estimated)
	return err
}
