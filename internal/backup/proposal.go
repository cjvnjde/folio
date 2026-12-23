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
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"folio/internal/vault"
)

// No checkout, archive extraction or path from a peer is ever used here.
// Materialize only changed candidates, keyed by object hash under the private
// temporary directory. Inspect the entire proposal before the first mutation.
type candidates struct {
	dir       string
	hashes    map[string]string
	manifests map[string]manifest
}

// materialize writes out what differs between two trees, within the limits of
// what a vault accepts.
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
						limits[oid] = vault.MaxNoteBytes
					}
					if prev, ok := ids[e.Path]; ok && prev != e.ID {
						limits[oid] = 256 << 20
						if e.Kind == vault.KindNote {
							limits[oid] = vault.MaxNoteBytes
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
				limit = vault.MaxNoteBytes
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

func (c candidates) read(obj object) ([]byte, error) {
	b, err := os.ReadFile(filepath.Join(c.dir, obj.oid))
	if err != nil {
		return nil, errImport
	}
	return b, nil
}

// catalog is one commit as the vault would see it: its files with their IDs.
type catalog struct {
	items   map[string]item           // by ID
	paths   map[string]string         // IDs by path
	files   tree                      // blobs by path
	threads map[string][]vault.Thread // changed discussions by the ID of their note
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

func digest(parts ...string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(parts, "\x00"))))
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
