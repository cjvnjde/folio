package vault

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"
	"syscall"
)

const (
	directory = "/"
	// The names of files that are not complete yet start with this.
	temporary = ".folio-"
	// The IDs of changes that follow from another one start with this.
	implicitOp = "implicit:"
)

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
	err := atomicFile(s.blobs, digest, src, false)
	if errors.Is(err, fs.ErrExist) {
		return nil // Another writer saved the same bytes meanwhile.
	}
	return err
}

func (s *Store) saveText(text string) (string, error) {
	digest := hash([]byte(text))
	return digest, s.saveBlob(digest, strings.NewReader(text))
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
