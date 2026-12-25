package vault

import (
	"errors"
	"fmt"
	"os"
	"path"
	"strings"
	"syscall"
	"unicode/utf8"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// checkName finds out whether the file system can store a name. It has to
// happen before the change is in the journal, which only goes forward.
func (s *Store) checkName(name string) error {
	const dir = ".workspace/names"
	if err := ensureDir(s.root, dir); err != nil {
		return err
	}
	p := path.Join(dir, name)
	f, err := s.root.OpenFile(p, os.O_WRONLY|os.O_CREATE, 0600)
	if errors.Is(err, syscall.EILSEQ) || errors.Is(err, syscall.EINVAL) || errors.Is(err, syscall.ENAMETOOLONG) {
		return reject(fmt.Sprintf("this server can't store a file named %q", name))
	}
	if err != nil {
		return err
	}
	return errors.Join(f.Close(), s.root.Remove(p))
}

// ignoresCase tells whether the file system takes plan.md and Plan.md for the
// same file, as macOS does.
func ignoresCase(r *os.Root) bool {
	a, err := r.Lstat(".workspace")
	b, other := r.Lstat(".WORKSPACE")
	return err == nil && other == nil && os.SameFile(a, b)
}

var foldCase = cases.Fold()

// key is the same for two paths that the file system can't keep apart. Those
// that ignore case also take é for e with an accent behind it.
//
// They fold case as Unicode says, which is more than lower case: ς is σ, ß is ss
// and İ is not i. Folding only swaps the two cases of Cherokee, so lower case
// follows it.
func (s *Store) key(p string) string {
	if !s.ignoreCase {
		return p
	}
	if strings.IndexFunc(p, func(r rune) bool { return r >= utf8.RuneSelf }) < 0 {
		return strings.ToLower(p) // plain letters need no tables
	}
	return norm.NFC.String(strings.ToLower(foldCase.String(norm.NFC.String(p))))
}

// occupied tells whether something that Folio doesn't track is at the path.
func (s *Store) occupied(p string) bool { return s.blocked[s.key(p)] }
