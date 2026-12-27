package vault

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"path"
	"slices"
	"time"
)

// This file writes a change that is ready: all of it or nothing, also when the server
// stops in between. commit puts the batch into the journal, applyDisk changes the files,
// and finalize adds the history and publishes the new heads. The next start finishes
// what is still in the journal.

// change is one new head, with what the history says about it.
type change struct {
	Head                 *item
	Summary, Alternative string
}

// delta is what becomes of one path on disk. Before and After are tokens: content
// hashes, "/" for directories, or empty for absence. A replay can therefore
// distinguish a not-yet-applied write from an already completed one and from an
// unrelated out-of-band edit.
type delta struct{ Path, Before, After string }

func (d delta) changesKind() bool {
	return d.Before != "" && d.After != "" && (d.Before == directory) != (d.After == directory)
}

// batch is everything that one operation changes.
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
	Purge                                  []string   `json:",omitempty"`
	Sizes                                  []sizeMove `json:",omitempty"`
	Disk                                   []delta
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
	if len(b.Sizes) != 0 {
		s.sizesMoved()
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
	for _, m := range b.Sizes {
		if err = writeSize(tx, m); err != nil {
			return err
		}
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
