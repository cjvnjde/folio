package vault

import (
	"cmp"
	"database/sql"
	"errors"
	"io/fs"
	"math/big"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"folio/internal/merge"
)

var identifier = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

func ValidID(id string) bool { return identifier.MatchString(id) }

var uuid = regexp.MustCompile(`(?i)^([0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$`)

// LinksTo reports whether page, the part after /n/ in an address, stands for
// the file. It is the file's ID or a name and a code, as in launch-plan-k3f9x2.
// The code is the end of the ID in base 36, at least six characters of it. The
// name can be out of date. web/src/vault/address.ts builds the same addresses.
func LinksTo(page, id string) bool {
	if page == id {
		return true
	}
	code := strings.ToLower(page[strings.LastIndexByte(page, '-')+1:])
	if len(code) < 6 || uuid.MatchString(page) || !uuid.MatchString(id) {
		return false
	}
	n, _ := new(big.Int).SetString(strings.ReplaceAll(id, "-", ""), 16)
	full := n.Text(36)
	return strings.HasSuffix(strings.Repeat("0", 25-len(full))+full, code)
}

func ValidPath(p string) bool {
	if !fs.ValidPath(p) || len(p) > 4095 || strings.ContainsAny(p, `\:`) || strings.IndexFunc(p, unicode.IsControl) >= 0 {
		return false
	}
	for part := range strings.SplitSeq(p, "/") {
		if strings.HasPrefix(part, ".") || len(part) > 255 {
			return false
		}
		if dec, err := url.PathUnescape(part); err == nil && (strings.HasPrefix(dec, ".") || strings.ContainsAny(dec, `/\`)) {
			return false
		}
	}
	return true
}
func fileKind(p string) Kind {
	if strings.EqualFold(path.Ext(p), ".md") {
		return KindNote
	}
	return KindAsset
}
func parentPath(p string) string {
	d := path.Dir(p)
	if d == "." {
		return ""
	}
	return d
}
func nested(p, dir string) bool { return dir == "" || strings.HasPrefix(p, dir+"/") }
func natural(a, b string) int {
	for len(a) > 0 && len(b) > 0 {
		if a[0] >= '0' && a[0] <= '9' && b[0] >= '0' && b[0] <= '9' {
			i, j := 0, 0
			for i < len(a) && a[i] >= '0' && a[i] <= '9' {
				i++
			}
			for j < len(b) && b[j] >= '0' && b[j] <= '9' {
				j++
			}
			x, y := strings.TrimLeft(a[:i], "0"), strings.TrimLeft(b[:j], "0")
			if n := cmp.Or(cmp.Compare(len(x), len(y)), strings.Compare(x, y), cmp.Compare(i, j)); n != 0 {
				return n
			}
			a, b = a[i:], b[j:]
			continue
		}
		x, i := utf8.DecodeRuneInString(a)
		y, j := utf8.DecodeRuneInString(b)
		if n := cmp.Compare(unicode.ToLower(x), unicode.ToLower(y)); n != 0 {
			return n
		}
		a, b = a[i:], b[j:]
	}
	return cmp.Compare(len(a), len(b))
}
func sortEntries(entries []Entry) {
	slices.SortFunc(entries, func(a, b Entry) int {
		if (a.Kind == KindFolder) != (b.Kind == KindFolder) {
			if a.Kind == KindFolder {
				return -1
			}
			return 1
		}
		if n := natural(a.Path, b.Path); n != 0 {
			return n
		}
		return strings.Compare(a.ID, b.ID)
	})
}

// Resolve the parent by identity, not the last known name of its directory.
// Missing path components are real folders, with their own revisions.
func (w *work) folder(p string, strict bool) (string, error) {
	if w.s.occupied(p) {
		return "", reject("destination occupied by an unsupported file")
	}
	if p == "" {
		return "", nil
	}
	key := w.s.key(p)
	for _, h := range w.heads {
		if !h.Deleted && w.s.key(h.Path) == key {
			if h.Kind != KindFolder {
				return "", reject("destination is not a folder")
			}
			return h.ID, nil
		}
	}
	if strict {
		return "", ErrNotFound
	}
	// The destination itself may have moved while this device was offline.
	// Resolve its stable identity from the path visible at the submitted base;
	// doing so also exposes concurrent A-into-B / B-into-A cycles to layout.
	if w.baseCursor > 0 && w.baseCursor < w.s.cursor {
		var id string
		err := w.s.db.QueryRow(`SELECT min(id) FROM vault_paths AS p
 			WHERE path=? AND NOT EXISTS (
 				SELECT 1 FROM vault_paths AS q WHERE q.id=p.id AND q.cursor>p.cursor AND q.cursor<=?
 			) HAVING count(DISTINCT id)=1`, p, w.baseCursor).Scan(&id)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", err
		}
		if h := w.heads[id]; h != nil && h.Kind == KindFolder && !h.Deleted {
			return id, nil
		}
	}
	parent, err := w.folder(parentPath(p), false)
	if err != nil {
		return "", err
	}
	h := w.add(newID(), p, KindFolder)
	h.Parent = parent
	return h.ID, nil
}
func (w *work) locate(h *item, o Operation) error {
	if w.s.occupied(o.Path) {
		return reject("destination occupied by an unsupported file")
	}
	if !ValidPath(o.Path) || h.Kind != KindFolder && h.Kind != fileKind(o.Path) {
		return reject("invalid destination or file extension")
	}
	if o.Strict {
		key := w.s.key(o.Path)
		for _, other := range w.heads {
			if other.ID != h.ID && !other.Deleted && w.s.key(other.Path) == key {
				return reject("destination exists")
			}
		}
	}
	if h.Kind == KindFolder && nested(o.Path, h.Path) && w.origin != nil && nested(o.Path, w.origin.Path) {
		return reject("cannot move a folder into itself")
	}
	p, name := parentPath(o.Path), path.Base(o.Path)
	if w.origin == nil || path.Base(w.origin.Path) != name {
		if w.origin == nil || w.wins(h.NameAt, w.origin.NameAt) {
			h.Name = name
			h.NameAt = w.stamp
		} else {
			w.explain(h.ID, "kept later rename")
		}
	}
	if w.origin == nil || parentPath(w.origin.Path) != p {
		if w.origin == nil || w.wins(h.ParentAt, w.origin.ParentAt) {
			id, err := w.folder(p, o.Strict)
			if err != nil {
				return err
			}
			h.Parent = id
			h.ParentAt = w.stamp
		} else {
			w.explain(h.ID, "kept later move")
		}
	}
	return nil
}
func (w *work) revive(h *item) {
	for h != nil && h.Deleted {
		h = w.touch(h.ID)
		for _, occupant := range w.heads {
			if !occupant.Deleted && w.s.key(occupant.Path) == w.s.key(h.Path) {
				// Restoring an old file is a new claim to an occupied name.
				// Never displace the new occupant merely because the deleted
				// file was originally created earlier.
				h.NameAt = w.stamp
				break
			}
		}
		h.Deleted = false
		h.LifeAt = w.stamp
		h = w.heads[h.Parent]
	}
}

// A trashed subtree can share its entire path with another live subtree.
// Follow the published parent IDs, before any moves or revivals in this batch.
func (w *work) descendant(child *item, folder string) bool {
	for parent := w.s.items[child.Parent]; parent != nil; parent = w.s.items[parent.Parent] {
		if parent.ID == folder {
			return true
		}
	}
	return false
}

func (w *work) life(h *item, deleted bool) {
	if w.origin != nil && !w.wins(h.LifeAt, w.origin.LifeAt) {
		if h.Deleted != deleted {
			w.explain(h.ID, "kept later deletion or edit")
		}
		return
	}
	previous, group := h.LifeAt, h.TrashGroup
	sameDeletion := func(c *item) bool {
		return c.Deleted && c.LifeAt == previous && c.TrashGroup == group
	}
	if deleted && h.Kind == KindFolder {
		for id, c := range w.heads {
			// A second device deleting the same folder advances only the
			// original deletion group, so it can still be restored together.
			if c.Deleted != h.Deleted || c.Deleted && !sameDeletion(c) || !w.descendant(c, h.ID) {
				continue
			}
			if merge.Later(c.LifeAt, w.stamp) {
				deleted = false
				w.explain(h.ID, "retained folder for a later child edit")
				continue
			}
			n := w.touch(id)
			n.Deleted = true
			n.LifeAt = w.stamp
		}
	}
	if !deleted && h.Deleted {
		w.revive(h)
		if h.Kind == KindFolder {
			for id, c := range w.heads {
				if sameDeletion(c) && w.descendant(c, h.ID) {
					w.revive(w.touch(id))
				}
			}
		}
	}
	h.LifeAt = w.stamp
	h.Deleted = deleted
}

// Materialize desired parent/name fields together, irrespective of the order
// concurrent moves arrived. Cut one deterministic edge per parent cycle.
func (w *work) layout() error {
	for _, h := range w.heads {
		if !h.Deleted && h.Parent != "" {
			w.revive(w.heads[h.Parent])
		}
	}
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
	groups := map[string][]*item{}
	for _, h := range w.heads {
		if !h.Deleted {
			groups[h.Parent] = append(groups[h.Parent], h)
		}
	}
	var walk func(string, string) error
	walk = func(parent, dir string) error {
		children := groups[parent]
		slices.SortFunc(children, func(a, b *item) int {
			if c := strings.Compare(w.s.key(a.Name), w.s.key(b.Name)); c != 0 {
				return c
			}
			x, y := a.NameAt, b.NameAt
			if merge.Later(a.ParentAt, x) {
				x = a.ParentAt
			}
			if merge.Later(b.ParentAt, y) {
				y = b.ParentAt
			}
			if merge.Later(x, y) {
				return 1
			}
			if merge.Later(y, x) {
				return -1
			}
			return strings.Compare(a.ID, b.ID)
		})
		used := map[string]bool{}
		reserved := map[string]bool{}
		for _, h := range children {
			reserved[w.s.key(h.Name)] = true
		}
		for _, h := range children {
			name := h.Name
			if used[w.s.key(name)] || w.s.occupied(path.Join(dir, name)) {
				ext := path.Ext(name)
				stem := strings.TrimSuffix(name, ext)
				for i := 0; ; i++ {
					suffix := "-" + hash([]byte(h.ID + strings.Repeat("-", i)))[:7]
					for len(stem)+len(suffix)+len(ext) > 255 && len(stem) > 0 {
						_, n := utf8.DecodeLastRuneInString(stem)
						stem = stem[:len(stem)-n]
					}
					name = stem + suffix + ext
					if k := w.s.key(name); !used[k] && !reserved[k] && !w.s.occupied(path.Join(dir, name)) {
						break
					}
				}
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
				if err := walk(h.ID, p); err != nil {
					return err
				}
			}
		}
		return nil
	}
	return walk("", "")
}
