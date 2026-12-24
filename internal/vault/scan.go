package vault

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"log"
	"maps"
	"os"
	"path"
	"syscall"
	"time"
)

type diskFile struct {
	kind  Kind
	token string
	stat  fs.FileInfo // nil when it can't be read
	// An empty folder of a restored vault: Git doesn't keep those on disk.
	absent bool
	// Whether another change would have given the file another time.
	settled bool
}

// unchanged tells whether a file still has the content that was read. Programs can
// set back the time of a change, but not the time of the last change of anything
// about the file, which the system keeps.
func (f diskFile) unchanged(st fs.FileInfo) bool {
	return f.stat != nil && f.settled && os.SameFile(f.stat, st) && st.Size() == f.stat.Size() &&
		st.ModTime() == f.stat.ModTime() && changeTime(st).Equal(changeTime(f.stat))
}

// changeTime is when anything about a file changed, or zero if the system doesn't tell.
func changeTime(st fs.FileInfo) time.Time {
	if sys, ok := st.Sys().(*syscall.Stat_t); ok {
		return time.Unix(ctime(sys))
	}
	return time.Time{}
}

// isSettled tells whether a change from now on gives a file a later time. The clock
// of files advances with the ticks of the system, and on some disks only every two
// seconds.
func isSettled(changed, now time.Time) bool {
	step := 2 * time.Second
	if changed.Nanosecond() != 0 {
		step = 50 * time.Millisecond
	}
	return now.Sub(changed) > step
}

var (
	// errUntracked marks what stays on disk without being an entry of the vault:
	// links and special files.
	errUntracked = errors.New("not a file of the vault")
	// errNoText marks a note that the editor can't open.
	errNoText = errors.New("not UTF-8 text of at most 4 MiB")
)

// inventory lists the files and folders of the vault by path. It reads the
// content of a file only if the file looks different from the last time, or if
// full is set.
func (s *Store) inventory(full bool) (map[string]diskFile, error) {
	files := map[string]diskFile{}
	blocked := map[string]bool{}
	noText := map[string]bool{}
	allRead := true
	// A file that can't be read is still there. Folio keeps what it knows about
	// it, and doesn't touch one that it doesn't know. The same goes for a note
	// without a valid text: another program may be about to write the rest of it.
	unreadable := func(p string) {
		allRead = false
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
		case errors.Is(err, errNoText):
			unreadable(p)
			if noText[p] = true; !s.noText[p] && !blocked[s.key(p)] {
				log.Printf("%q is %v: Folio keeps its last version until that changes", p, err)
			}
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
		s.blocked, s.noText, s.allRead = blocked, noText, allRead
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
	file := diskFile{kind: fileKind(p), stat: st, settled: isSettled(changeTime(st), time.Now())}
	if file.kind == KindNote {
		// A binary file named .md or a note outside the editor's size budget
		// must not prevent the rest of a plain vault from opening.
		if st.Size() > MaxNoteBytes {
			return diskFile{}, errNoText
		}
		raw, err := s.readNote(p)
		if err != nil {
			return diskFile{}, err
		}
		if !validNote(string(raw)) {
			return diskFile{}, errNoText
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

// verify hashes all files again without holding up anyone. What differs from the last
// scan is read anew by the next one. A scan sees almost every change by itself, but
// some network file systems don't report all of them.
func (s *Store) verify(ctx context.Context) error {
	s.mu.RLock()
	files := maps.Clone(s.observed)
	s.mu.RUnlock()
	for p, f := range files {
		if f.stat == nil || f.kind == KindFolder {
			continue
		}
		if err := s.canceled(ctx); err != nil {
			return err
		}
		if actual, err := token(s.root, p); err == nil && actual == f.token {
			continue
		}
		s.mu.Lock()
		if now := s.observed[p]; now.token == f.token {
			delete(s.observed, p)
		}
		s.mu.Unlock()
	}
	return nil
}

// readNote stops reading one byte after the limit, so that a note which grows
// meanwhile is seen as too large.
func (s *Store) readNote(p string) ([]byte, error) {
	file, err := s.root.Open(p)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return io.ReadAll(io.LimitReader(file, MaxNoteBytes+1))
}
