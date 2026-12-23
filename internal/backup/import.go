package backup

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"folio/internal/vault"
)

var errImport = errors.New("could not apply remote changes; check vault storage and remote paths or comments, then retry")

// No checkout, archive extraction or path from a peer is ever used here.
// Materialize only changed candidates, keyed by object hash under the private
// temporary directory. Inspect the entire proposal before the first mutation.
type candidates struct {
	dir       string
	hashes    map[string]string
	manifests map[string]manifest
}

func (c candidates) read(obj object) ([]byte, error) {
	b, err := os.ReadFile(filepath.Join(c.dir, obj.oid))
	if err != nil {
		return nil, errImport
	}
	return b, nil
}

func (g git) materialize(ctx context.Context, dir string, a, b tree) (candidates, error) {
	c := candidates{dir, map[string]string{}, map[string]manifest{}}
	limits := map[string]int64{}
	// An anchor is relative to its source document, even when only the
	// comment file changed. Materialize that source for the merge engine.
	ids := map[string]string{}
	for _, t := range []tree{a, b} {
		if obj, ok := t[manifestName]; ok {
			if _, seen := c.manifests[obj.oid]; seen {
				continue
			}
			size, err := g.run(ctx, nil, "cat-file", "-s", obj.oid)
			if err != nil {
				return c, errImport
			}
			n, err := strconv.ParseInt(size, 10, 64)
			if err != nil || n > 32<<20 {
				return c, errUnsafe
			}
			raw, err := g.run(ctx, nil, "cat-file", "blob", obj.oid)
			if err != nil {
				return c, errImport
			}
			var m manifest
			if json.Unmarshal([]byte(raw), &m) != nil || m.Version != 1 {
				return c, errUnsafe
			}
			c.manifests[obj.oid] = m
			for _, e := range m.Entries {
				if oid := t[e.Path].oid; oid != "" {
					if e.Kind == vault.KindNote && a[threadName(e.ID)] != b[threadName(e.ID)] {
						limits[oid] = 4 << 20
					}
					if prev, ok := ids[e.Path]; ok && prev != e.ID {
						limits[oid] = 256 << 20
						if e.Kind == vault.KindNote {
							limits[oid] = 4 << 20
						}
					}
					ids[e.Path] = e.ID
				}
			}
		}
	}
	for _, t := range []tree{a, b} {
		for name, obj := range t {
			limit := int64(256 << 20)
			switch {
			case name == manifestName:
				continue
			case a[name] == b[name]:
				continue
			case threadID(name) != "":
				limit = 32 << 20
			case strings.EqualFold(path.Ext(name), ".md"):
				limit = 4 << 20
			}
			if prev, ok := limits[obj.oid]; !ok || limit < prev {
				limits[obj.oid] = limit
			}
		}
	}
	var in strings.Builder
	for oid := range limits {
		in.WriteString(oid)
		in.WriteByte('\n')
	}
	out, err := g.run(ctx, strings.NewReader(in.String()), "cat-file", "--batch-check")
	if err != nil {
		return c, errImport
	}
	var total int64
	for row := range strings.SplitSeq(out, "\n") {
		if row == "" {
			continue
		}
		v := strings.Fields(row)
		if len(v) != 3 || v[1] != "blob" {
			return c, errUnsafe
		}
		size, err := strconv.ParseInt(v[2], 10, 64)
		if err != nil || size < 0 || size > limits[v[0]] || total+size > 1<<30 {
			return c, errors.New("Git import exceeds size limits; split the remote changes before retrying")
		}
		total += size
	}
	for oid := range limits {
		f, err := os.OpenFile(filepath.Join(dir, oid), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return c, errImport
		}
		h := sha256.New()
		err = g.pipe(ctx, nil, io.MultiWriter(f, h), "cat-file", "blob", oid)
		if closeErr := f.Close(); err != nil || closeErr != nil {
			return c, errImport
		}
		c.hashes[oid] = fmt.Sprintf("%x", h.Sum(nil))
	}
	for name, obj := range b {
		if obj == a[name] || !strings.EqualFold(path.Ext(name), ".md") {
			continue
		}
		raw, err := c.read(obj)
		if err != nil {
			return c, err
		}
		if !utf8.Valid(raw) || bytes.IndexByte(raw, 0) >= 0 {
			return c, errUnsafe
		}
	}
	return c, nil
}

type catalog struct {
	items   map[string]item
	paths   map[string]string
	files   tree
	threads map[string][]vault.Thread
}

func digest(parts ...string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(parts, "\x00"))))
}

// A foreign Git editor can leave the manifest stale. Prefer explicit IDs;
// otherwise match an existing path or an unambiguous exact-content rename.
func (c candidates) catalog(files tree, previous catalog, local map[string]string, base string) (catalog, error) {
	cat := catalog{map[string]item{}, map[string]string{}, files, map[string][]vault.Thread{}}
	m := c.manifests[files[manifestName].oid]
	declared := map[string]item{}
	ids := map[string]bool{}
	for _, e := range m.Entries {
		if !vault.ValidID(e.ID) || !vault.ValidPath(e.Path) || !allowed(e.Path) || e.Deleted || declared[e.Path].ID != "" || ids[e.ID] {
			return cat, errUnsafe
		}
		declared[e.Path] = e
		ids[e.ID] = true
		if e.Kind == vault.KindFolder {
			if _, ok := files[e.Path]; ok {
				return cat, errUnsafe
			}
			cat.items[e.ID] = e
			cat.paths[e.Path] = e.ID
		}
	}
	removed := map[string][]string{}
	added := map[string]int{}
	for name, obj := range previous.files {
		if id := previous.paths[name]; files[name].oid == "" && id != "" && !ids[id] {
			removed[obj.oid] = append(removed[obj.oid], id)
		}
	}
	for name, obj := range files {
		if previous.files[name].oid == "" {
			added[obj.oid]++
		}
	}
	for name, obj := range files {
		if name == manifestName || threadID(name) != "" {
			continue
		}
		kind := vault.KindAsset
		if strings.EqualFold(path.Ext(name), ".md") {
			kind = vault.KindNote
		}
		e, ok := declared[name]
		if ok && e.Kind != kind {
			return cat, errUnsafe
		}
		if !ok {
			id := previous.paths[name]
			if ids[id] {
				id = "" // the manifest says that file is elsewhere now
			}
			if id == "" && added[obj.oid] == 1 && len(removed[obj.oid]) == 1 {
				id = removed[obj.oid][0]
			}
			if id == "" {
				id = local[name]
			}
			if id == "" {
				id = "git_" + digest(base, name)[:32]
			}
			e.Entry = vault.Entry{ID: id, Path: name, Kind: kind}
		}
		if _, exists := cat.items[e.ID]; exists {
			return cat, errUnsafe
		}
		if hash := c.hashes[obj.oid]; hash != "" && hash != e.Hash {
			e.Hash = hash
			e.UpdatedAt = time.Time{}
		}
		cat.items[e.ID] = e
		cat.paths[name] = e.ID
	}
	for name, obj := range files {
		id := threadID(name)
		if id == "" || c.hashes[obj.oid] == "" {
			continue
		}
		if cat.items[id].Kind != vault.KindNote {
			// A foreign editor deleted the note but left its metadata.
			if previous.items[id].Kind == vault.KindNote && previous.files[name] == obj {
				continue
			}
			return cat, errUnsafe
		}
		raw, err := c.read(obj)
		if err != nil {
			return cat, err
		}
		var threads []vault.Thread
		if json.Unmarshal(raw, &threads) != nil {
			return cat, errUnsafe
		}
		seen := map[string]bool{}
		for _, th := range threads {
			if !vault.ValidID(th.ID) || th.DocumentID != id || seen[th.ID] {
				return cat, errUnsafe
			}
			if th.Status != vault.ThreadStatusOpen && th.Status != vault.ThreadStatusResolved && th.Status != vault.ThreadStatusDetached || th.Quote == "" || len(th.Messages) == 0 {
				return cat, errUnsafe
			}
			for _, message := range th.Messages {
				if message.ID == "" || len(message.ID) > 256 || message.Author == "" || strings.TrimSpace(message.Text) == "" {
					return cat, errUnsafe
				}
			}
			seen[th.ID] = true
		}
		cat.threads[id] = threads
	}
	return cat, nil
}

// Parse first-parent path times in a single invocation. These are estimates
// only for changes with no corresponding portable edit time.
func (g git) editTimes(ctx context.Context, base, tip string) (map[string]time.Time, error) {
	out, err := g.run(ctx, nil, "log", "--first-parent", "--diff-merges=first-parent", "--no-show-signature", "--no-renames", "--name-only", "-z", "--format=%x00%x00%ct", base+".."+tip)
	if err != nil {
		return nil, errImport
	}
	times := map[string]time.Time{}
	for block := range strings.SplitSeq(out, "\x00\x00") {
		block = strings.Trim(block, "\x00\n")
		if block == "" {
			continue
		}
		date, names, _ := strings.Cut(block, "\x00")
		n, err := strconv.ParseInt(date, 10, 64)
		if err != nil {
			return nil, errImport
		}
		stamp := time.Unix(n, 0).UTC()
		if times[""].IsZero() {
			times[""] = stamp
		}
		for name := range strings.SplitSeq(strings.TrimPrefix(names, "\n"), "\x00") {
			if name != "" && times[name].IsZero() {
				times[name] = stamp
			}
		}
	}
	return times, nil
}

func (w *Worker) integrate(ctx context.Context, dir, base, tip string) error {
	a, err := w.repo.tree(ctx, base)
	if err != nil {
		return err
	}
	b, err := w.repo.tree(ctx, tip)
	if err != nil {
		return err
	}
	for _, files := range []tree{a, b} {
		if err := w.repo.validateTree(ctx, files); err != nil {
			return err
		}
	}
	stage, err := os.MkdirTemp(dir, "incoming-")
	if err != nil {
		return errImport
	}
	c, err := w.repo.materialize(ctx, stage, a, b)
	if err != nil {
		return err
	}
	entries, _ := w.store.Tree()
	local := map[string]vault.Entry{}
	paths := map[string]string{}
	for _, e := range entries {
		local[e.ID] = e
		if !e.Deleted {
			paths[e.Path] = e.ID
		}
	}
	before, err := c.catalog(a, catalog{}, paths, base)
	if err != nil {
		return err
	}
	// Name files without an ID after the common commit, not the tip: an import
	// that starts over for a newer tip must find the same IDs again.
	after, err := c.catalog(b, before, nil, base)
	if err != nil {
		return err
	}
	var folders []string
	for _, e := range after.items {
		if e.Kind == vault.KindFolder {
			folders = append(folders, e.Path)
		}
	}
	if ignored, err := w.repo.ignored(ctx, folders); err != nil || len(ignored) > 0 {
		return errUnsafe
	}
	times, err := w.repo.editTimes(ctx, base, tip)
	if err != nil {
		return err
	}
	var upserts, deletions []item
	for id, e := range after.items {
		old := before.items[id]
		here := local[id]
		if old.ID != "" && old.Kind != e.Kind || here.ID != "" && here.Kind != e.Kind {
			return errUnsafe
		}
		if old.Path != e.Path || a[old.Path] != b[e.Path] || a[threadName(id)] != b[threadName(id)] {
			// A remote branch can still contain a version predating a
			// permanent deletion. Keep its history, not a new live copy.
			if here.ID == "" {
				purged, err := w.store.Purged(id)
				if err != nil {
					return errImport
				}
				if purged {
					continue
				}
			}
			upserts = append(upserts, e)
		}
	}
	for id, e := range before.items {
		if after.items[id].ID == "" && local[id].ID != "" {
			deletions = append(deletions, e)
		}
	}
	// Parent folders precede children; deletes run from leaves upwards.
	slices.SortFunc(upserts, func(a, b item) int { return strings.Compare(a.Path, b.Path) })
	slices.SortFunc(deletions, func(a, b item) int { return strings.Compare(b.Path, a.Path) })
	for _, e := range append(upserts, deletions...) {
		if err := ctx.Err(); err != nil {
			return err
		}
		old := before.items[e.ID]
		deleted := after.items[e.ID].ID == ""
		stamp := e.UpdatedAt
		if deleted || stamp.IsZero() || stamp.Equal(old.UpdatedAt) {
			stamp = times[e.Path]
			if stamp.IsZero() {
				stamp = times[manifestName]
			}
			if stamp.IsZero() {
				stamp = times[""]
			}
		}
		here := local[e.ID]
		op := vault.Operation{DeviceID: "git-" + tip + "-" + e.ID, Source: "git", EntityID: e.ID, EditedAt: stamp, FileKind: e.Kind, Path: e.Path}
		if old.ID != "" && here.ID != "" {
			op.BaseRevision = w.revision(here, old)
		}
		apply := func(kind vault.OpKind) error {
			op.Kind = kind
			var thread string
			if op.Thread != nil {
				thread = op.Thread.ID
			}
			key := digest(tip, e.ID, string(kind), thread)
			op.OpID = "git-" + key
			op.RequestHash = key
			op.DeviceSequence++
			if _, err := w.store.Apply(op); err != nil {
				return errImport
			}
			return nil
		}
		if deleted {
			// The notes in it that the remote also deleted are in the trash by
			// now. What is left was added or changed here, or is still in the
			// remote tree: trashing the folder would take it along.
			if e.Kind == vault.KindFolder && w.occupied(e.ID) {
				continue
			}
			if err := apply(vault.OpKindTrash); err != nil {
				return err
			}
			continue
		}
		// The common commit does not have this file, but the vault knows it.
		// Either the remote brought it back from the trash, or an import that
		// was interrupted has already created it.
		known := old.ID == "" && here.ID != ""
		if known {
			// Bringing a file back restores its old edit time as well. The
			// commit that did it is what has to be later than the deletion.
			if t := times[e.Path]; t.After(op.EditedAt) {
				op.EditedAt = t
			}
			if here.Deleted {
				if err := apply(vault.OpKindRestore); err != nil {
					return err
				}
			}
		}
		if old.ID != "" && here.ID != "" && old.Path != e.Path && !carried(before, after, old, e) || known && here.Path != e.Path {
			if err := apply(vault.OpKindMove); err != nil {
				return err
			}
		}
		if here.ID == "" || e.Kind != vault.KindFolder && (known && here.Hash != e.Hash || !known && a[old.Path].oid != b[e.Path].oid) {
			kind := vault.OpKindCreate
			if e.Kind != vault.KindFolder {
				raw, err := c.read(b[e.Path])
				if err != nil {
					return err
				}
				if e.Kind == vault.KindAsset {
					kind = vault.OpKindAsset
					op.Data = raw
					if here.ID != "" {
						// Without a common revision, the later content wins
						// unless the first one was never replaced.
						op.BaseRevision = max(op.BaseRevision, 1)
					}
				} else {
					op.Text = string(raw)
					if known {
						kind = vault.OpKindEdit
					} else if old.ID != "" && here.ID != "" {
						kind = vault.OpKindEdit
						base, err := c.read(a[old.Path])
						if err != nil {
							return err
						}
						text := string(base)
						op.BaseText = &text
					}
				}
			}
			if err := apply(kind); err != nil {
				return err
			}
		}
		if a[threadName(e.ID)] != b[threadName(e.ID)] {
			op.Text = ""
			if len(after.threads[e.ID]) > 0 {
				raw, err := c.read(b[e.Path])
				if err != nil {
					return err
				}
				source := string(raw)
				op.BaseText = &source
			}
			remaining := make(map[string]bool, len(after.threads[e.ID]))
			for _, th := range after.threads[e.ID] {
				remaining[th.ID] = true
				op.Thread = &th
				if !th.UpdatedAt.IsZero() {
					op.EditedAt = th.UpdatedAt
				}
				if err := apply(vault.OpKindThread); err != nil {
					return err
				}
			}
			for _, th := range before.threads[e.ID] {
				if remaining[th.ID] {
					continue
				}
				op.Thread, op.DeleteThread, op.EditedAt = &th, true, stamp
				op.BaseText = nil
				if err := apply(vault.OpKindThread); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// carried reports whether an entry has a new path only because its folder
// moved. Moving the folder moves it along, to wherever that folder ends up.
func carried(before, after catalog, old, now item) bool {
	was, is := before.paths[path.Dir(old.Path)], after.paths[path.Dir(now.Path)]
	return was != "" && was == is && path.Base(old.Path) == path.Base(now.Path)
}

// occupied reports whether a folder has live entries.
func (w *Worker) occupied(id string) bool {
	folder, ok := w.store.Lookup(id)
	if !ok || folder.Deleted {
		return false
	}
	entries, _ := w.store.Tree()
	return slices.ContainsFunc(entries, func(e vault.Entry) bool {
		return !e.Deleted && strings.HasPrefix(e.Path, folder.Path+"/")
	})
}

func (w *Worker) revision(here vault.Entry, old item) int64 {
	matches := func(e vault.Entry) bool { return !e.Deleted && e.Hash == old.Hash && e.Path == old.Path }
	if matches(here) {
		return here.Revision
	}
	before := here.Revision
	for {
		history, err := w.store.HistoryPage(here.ID, before, 100)
		if err != nil || len(history) == 0 {
			return 0
		} // Git supplies exact base text for notes.
		for _, r := range history {
			if matches(r.Entry) {
				return r.Revision
			}
		}
		before = history[len(history)-1].Revision
	}
}
