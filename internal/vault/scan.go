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
	// errChanging marks a file that another program writes, moves or removes just
	// now. It waits for the next scan.
	errChanging = errors.New("changed while it was read")
)

// waits tells whether an error is about a file that can't be read for now: Folio
// has no permission, or another program changes the file or the folders above it.
func waits(err error) bool {
	return errors.Is(err, errChanging) || errors.Is(err, fs.ErrPermission) ||
		errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR)
}

// inventory lists the files and folders of the vault by path. It reads the
// content of a file only if the file looks different from the last time, or if
// full is set.
func (s *Store) inventory(full bool) (map[string]diskFile, error) {
	var last map[string]diskFile
	if !full {
		last = s.observed
	}
	files, moved, err := s.walk(last)
	// What gets another name while the folders are read can be listed under both
	// names, under none, or under one that is gone when its turn comes. It would be
	// a new entry then, or its entry would go to the trash. Another look finds it in
	// one place, so that it stays the same entry, and reads only what changed since.
	for look := 1; err == nil && moved && look < looks; look++ {
		files, moved, err = s.walk(files)
	}
	return files, err
}

// looks is how often a scan reads the folders at most, if they keep changing.
const looks = 3

// walk reads the folders once, and the content of the files that look different
// from last. Moved tells that a folder got or lost a name meanwhile.
func (s *Store) walk(last map[string]diskFile) (files map[string]diskFile, moved bool, err error) {
	files = map[string]diskFile{}
	folders := map[string]fs.FileInfo{} // as they were before their names were read
	blocked := map[string]bool{}
	noText := map[string]bool{}
	unread := map[string]bool{}
	allRead := true
	// A file that can't be read is still there. Folio keeps what it knows about
	// it, and doesn't touch one that it doesn't know. The same goes for a note
	// without a valid text: another program may be about to write the rest of it.
	// And for a file that changes or goes away while the scan reads it: the next
	// scan finds out what became of it.
	unreadable := func(p string) {
		allRead = false
		s.setAside(files, blocked, unread, p)
	}
	err = fs.WalkDir(s.root.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err == nil && p != "." && !ValidPath(p) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		var file diskFile
		if err == nil {
			file, err = s.scan(p, d, last)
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
		case waits(err) && p != ".":
			unreadable(p)
			if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
				moved = true
			}
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		case err != nil:
			return err
		}
		if file.kind == KindFolder {
			folders[p] = file.stat
		}
		if p != "." {
			files[p] = file
		}
		return nil
	})
	if err != nil {
		return files, moved, err
	}
	// No error tells of a name that came or went while its folder was listed. The
	// times of the folder do.
	for p, before := range folders {
		if now, err := s.root.Lstat(p); err != nil || !os.SameFile(before, now) ||
			!now.ModTime().Equal(before.ModTime()) || !changeTime(now).Equal(changeTime(before)) {
			moved = true
			break
		}
	}
	s.blocked, s.noText, s.unread, s.allRead = blocked, noText, unread, allRead
	s.stays = s.withoutLeft(files)
	return files, moved, nil
}

// setAside leaves a path out of what a scan found, with everything below it. The
// entries that Folio knows there keep their last version. What it doesn't know only
// holds its name.
func (s *Store) setAside(files map[string]diskFile, blocked, unread map[string]bool, p string) {
	delete(files, p)
	blocked[s.key(p)] = true
	for _, h := range s.items {
		if !h.Deleted && (h.Path == p || nested(h.Path, p)) {
			files[h.Path] = diskFile{kind: h.Kind, token: diskToken(h)}
			unread[h.Path] = true
			delete(blocked, s.key(p))
		}
	}
}

func (s *Store) scan(p string, d fs.DirEntry, last map[string]diskFile) (diskFile, error) {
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
	if prev := last[p]; prev.unchanged(st) {
		return prev, nil
	}
	file := diskFile{kind: FileKind(p), stat: st, settled: isSettled(changeTime(st), time.Now())}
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
		return diskFile{}, errChanging
	}
	// A download, a copy or a log grows while it is read. To notice that here saves
	// making a copy of it that would not be kept.
	if now, err := s.root.Lstat(p); err != nil {
		return diskFile{}, err
	} else if now.Size() != st.Size() {
		return diskFile{}, errChanging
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
