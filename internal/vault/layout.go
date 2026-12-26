package vault

import (
	"errors"
	"maps"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"folio/internal/merge"
)

// Materialize desired parent/name fields together, irrespective of the order
// concurrent moves arrived.
func (w *work) layout() error {
	for id, h := range maps.Clone(w.heads) {
		if h.Deleted || h.Parent == "" {
			continue
		}
		parent := w.heads[h.Parent]
		if parent == nil {
			// The folder was deleted for good while the file was in the trash. If
			// something else has its name now, the file goes to the root.
			folder, err := w.folder(parentPath(h.Path))
			if err != nil && !errors.Is(err, ErrRejected) {
				return err
			}
			w.touch(id).Parent = folder
			parent = w.heads[folder]
		}
		w.revive(parent)
	}
	w.cutCycles()
	children := map[string][]*item{}
	for _, h := range w.heads {
		if !h.Deleted {
			children[h.Parent] = append(children[h.Parent], h)
		}
	}
	return w.assignPaths(children, w.s.staying(), "", "")
}

// cutCycles moves one folder of each parent cycle to the root: the one that got
// its parent first, so that every device cuts the same one.
func (w *work) cutCycles() {
	done := map[string]bool{}
	for id, h := range w.heads {
		if done[id] || h.Deleted {
			continue
		}
		chain := map[string]bool{}
		for n := h; n != nil && !done[n.ID]; n = w.heads[n.Parent] {
			if chain[n.ID] {
				cut := n
				for a := w.heads[n.Parent]; a != nil && a.ID != n.ID; a = w.heads[a.Parent] {
					if merge.Later(cut.ParentAt, a.ParentAt) || cut.ParentAt == a.ParentAt && cut.ID > a.ID {
						cut = a
					}
				}
				w.touch(cut.ID).Parent = ""
				w.explain(cut.ID, "moved to root to avoid a folder cycle")
				break
			}
			chain[n.ID] = true
		}
		for k := range chain {
			done[k] = true
		}
	}
}

// assignPaths gives the entries of a folder, and those below it, their paths.
// Of several with one name, the first that claimed it keeps it. No file gets the path
// of a folder that stays on disk.
func (w *work) assignPaths(children map[string][]*item, stays func(p string) bool, folder, dir string) error {
	siblings := children[folder]
	slices.SortFunc(siblings, w.byClaim)
	reserved := map[string]bool{}
	for _, h := range siblings {
		reserved[w.s.key(h.Name)] = true
	}
	used := map[string]bool{}
	for _, h := range siblings {
		name := h.Name
		taken := func(name string) bool {
			p := path.Join(dir, name)
			return used[w.s.key(name)] || w.s.taken(p, h.Kind) || h.Kind != KindFolder && stays(p)
		}
		if taken(name) {
			name = freeName(h, func(name string) bool { return !reserved[w.s.key(name)] && !taken(name) })
			w.explain(h.ID, "name collision: saved as "+name)
		}
		used[w.s.key(name)] = true
		p := path.Join(dir, name)
		if !ValidPath(p) {
			return reject("resulting path is too long or unsafe")
		}
		if h.Path != p {
			w.touch(h.ID).Path = p
		}
		if h.Kind == KindFolder {
			if err := w.assignPaths(children, stays, h.ID, p); err != nil {
				return err
			}
		}
	}
	return nil
}

// byClaim sorts by name, then by when an entry got its name in this folder.
func (w *work) byClaim(a, b *item) int {
	if c := strings.Compare(w.s.key(a.Name), w.s.key(b.Name)); c != 0 {
		return c
	}
	claim := func(h *item) merge.Stamp {
		if merge.Later(h.ParentAt, h.NameAt) {
			return h.ParentAt
		}
		return h.NameAt
	}
	x, y := claim(a), claim(b)
	switch {
	case merge.Later(x, y):
		return 1
	case merge.Later(y, x):
		return -1
	}
	return strings.Compare(a.ID, b.ID)
}

// freeName adds a suffix to the name of an entry. It comes from the ID, so every
// attempt to apply the same change gives the same name.
func freeName(h *item, free func(string) bool) string {
	ext := path.Ext(h.Name)
	stem := strings.TrimSuffix(h.Name, ext)
	for i := 0; ; i++ {
		suffix := "-" + hash([]byte(h.ID + strings.Repeat("-", i)))[:7]
		for len(stem)+len(suffix)+len(ext) > 255 && len(stem) > 0 {
			_, n := utf8.DecodeLastRuneInString(stem)
			stem = stem[:len(stem)-n]
		}
		if name := stem + suffix + ext; free(name) {
			return name
		}
	}
}
