package vault

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"path"
	"slices"
	"strings"
	"time"

	"folio/internal/links"
)

// A page, a paper or code can use other files, such as figures, and names them in its
// text. Losing one of them is worse than keeping one too many, so any mention counts.

// largestSearch is how much of a paper or of code is searched. That is every upload with
// the usual limit, but only the beginning of a huge log that another program writes.
const largestSearch = 64 << 20

// namesFiles tells whether an attachment can name others: a page, a paper or code.
func namesFiles(p string) bool { return isMarkup(p) || TextPath(p) }

// isMarkup tells whether Folio can follow the links in an attachment.
func isMarkup(p string) bool {
	switch strings.ToLower(path.Ext(p)) {
	case ".html", ".htm", ".xhtml", ".svg", ".css", ".xml", ".mdx", ".txt", ".excalidraw":
		return true
	}
	return false
}

// textKey is a text to search for names. The same bytes can name more in a file of
// another type.
type textKey struct{ hash, ext string }

func textKeyOf(p, hash string) textKey { return textKey{hash, strings.ToLower(path.Ext(p))} }

// fileNames finds the files that a text names, by their full names or also by short ones.
type fileNames struct{ full, short links.Mentions }

func newFileNames() fileNames { return fileNames{links.Mentions{}, links.Mentions{}} }

func (n fileNames) add(id, p string) {
	n.full.Add(id, p)
	n.short.Add(id, p)
	if short := strings.TrimSuffix(p, path.Ext(p)); short != p {
		n.short.Add(id, short)
	}
}

// in returns the names that count in a file of this type. LaTeX finds plot.pdf for
// \includegraphics{plot} and chapter.tex for \input{chapter}, and Sphinx takes plot.* in
// reStructuredText. A name can also come from a macro, so it counts anywhere in the text.
func (n fileNames) in(ext string) links.Mentions {
	if ext == ".tex" || ext == ".rst" {
		return n.short
	}
	return n.full
}

// search finds the names in a text of any size.
func (n fileNames) search(src io.Reader, ext string, found func(id string)) error {
	if !isMarkup(ext) {
		src = io.LimitReader(src, largestSearch)
	}
	return n.in(ext).ScanReader(src, found)
}

func (s *Store) findNames(c textKey, names fileNames, found func(id string)) error {
	file, err := s.blobs.Open(c.hash)
	if err != nil {
		return err
	}
	defer file.Close()
	return names.search(file, c.ext, found)
}

// namesakes are the paths of the files with the same name.
type namesakes map[string][]string

func namesakesOf(paths map[string]string) namesakes {
	n := namesakes{}
	for _, p := range paths {
		name := links.Fold(path.Base(p))
		n[name] = append(n[name], p)
	}
	return n
}

func (n namesakes) of(p string) []string { return n[links.Fold(path.Base(p))] }

// closest tells whether no other file with the name of this one is closer to a text.
// Folio can't follow the paths in LaTeX and code, which often begin at a folder that is
// set elsewhere. But each of two papers has its own figures beside it.
func (n namesakes) closest(p, text string) bool {
	return !slices.ContainsFunc(n.of(p), func(other string) bool {
		return sharedFolders(other, text) > sharedFolders(p, text)
	})
}

// sharedFolders counts the folders that two files are both in.
func sharedFolders(a, b string) (n int) {
	one, two := strings.Split(path.Dir(a), "/"), strings.Split(path.Dir(b), "/")
	for n < min(len(one), len(two)) && one[n] == two[n] {
		n++
	}
	return n
}

// textCheck finds out which files the text files of the vault name. That can take
// seconds, so most of it happens before the cleanup holds up anyone.
type textCheck struct {
	*Store
	paths map[string]string    // the files to look for
	names fileNames            // what they are and were called
	named map[textKey][]string // the ones that each text names
}

func (s *Store) textsOf(ctx context.Context, now time.Time) (*textCheck, error) {
	t := &textCheck{Store: s, paths: map[string]string{}, names: newFileNames(), named: map[textKey][]string{}}
	texts, err := t.prepare(now)
	if err != nil {
		return nil, err
	}
	for _, c := range texts {
		if err := t.canceled(ctx); err != nil {
			return nil, err
		}
		// Someone can have deleted it for good meanwhile.
		if _, err := t.in(c); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
	}
	return t, nil
}

func (t *textCheck) prepare(now time.Time) (texts []textKey, err error) {
	t.mu.RLock()
	defer t.mu.RUnlock()
	due, err := t.due(now)
	if err != nil {
		return nil, err
	}
	if err = t.lookFor(due); err != nil || len(t.paths) == 0 {
		return nil, err
	}
	for _, h := range t.items {
		if h.Kind == KindAsset && !h.Deleted && namesFiles(h.Path) {
			texts = append(texts, textKeyOf(h.Path, h.Hash))
		}
	}
	return texts, nil
}

// lookFor sets which files to look for: those that the cleanup could move to the trash
// or delete, and those that it could bring back. The texts have to be read again for one
// that is new or has another name.
func (t *textCheck) lookFor(due []*item) error {
	added := map[string]bool{}
	add := func(h *item) {
		if h.Kind == KindAsset && t.paths[h.ID] != h.Path {
			t.paths[h.ID] = h.Path
			t.names.add(h.ID, h.Path)
			added[h.ID] = true
		}
	}
	for _, h := range due {
		if !h.Deleted {
			add(h)
		}
	}
	for _, h := range t.items {
		if h.Deleted && h.Unused {
			add(h)
		}
	}
	if len(added) == 0 {
		return nil
	}
	clear(t.named)
	return t.formerNames(added, t.names.add)
}

// in returns the files that a text names.
func (t *textCheck) in(c textKey) ([]string, error) {
	if ids, ok := t.named[c]; ok {
		return ids, nil
	}
	var ids []string
	if err := t.findNames(c, t.names, func(id string) {
		if t.paths[id] != "" && !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}); err != nil {
		return nil, err
	}
	t.named[c] = ids
	return ids, nil
}
