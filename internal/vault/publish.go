package vault

import (
	"slices"
	"strings"
	"time"
)

func diskToken(h *item) string {
	if h.Kind == KindFolder {
		return directory
	}
	return h.Hash
}

// publish works out what else follows from a change, such as new paths and
// links, and commits all of it as one batch.
//
// Observed is nil, or the files on disk if the change comes from there.
func (w *work) publish(observed map[string]string) error {
	if err := w.settle(observed != nil); err != nil {
		return err
	}
	changed, err := w.changed()
	if err != nil || len(changed) == 0 {
		return err
	}
	for _, id := range changed {
		if err := w.record(id); err != nil {
			return err
		}
	}
	if observed == nil {
		w.b.Disk = w.deltas(changed)
	} else {
		w.b.Disk = diff(observed, w.files())
	}
	if err := w.s.checkDisk(w.b.Disk); err != nil {
		return err
	}
	if w.b.Sizes, err = w.movedSizes(); err != nil {
		return err
	}
	w.b.prepared = w.heads
	return w.s.commit(&w.b)
}

// settle gives every entry its path and repairs the links between them.
func (w *work) settle(external bool) error {
	op := w.b.Op
	old := w.s.items[op.EntityID]
	inPlace := old != nil && !old.Deleted && (op.Kind == OpKindEdit || op.Kind == OpKindThread)
	back, err := w.bringBack()
	if err != nil {
		return err
	}
	if external || !inPlace || back {
		if err := w.layout(); err != nil {
			return err
		}
		// What is on disk came back as it is.
		if external {
			err = w.renameSizes()
		} else {
			err = w.relinkRestored()
		}
		if err != nil {
			return err
		}
		if err := w.rewriteMoves(external); err != nil {
			return err
		}
	}
	if h := w.heads[op.EntityID]; op.Kind == OpKindCreate && h.Kind == KindNote {
		_, text, err := w.repairOffline(h, "", h.Text)
		if err != nil {
			return err
		}
		h.Text = text
	}
	return nil
}

// changed lists the entries that this change touches. The one of the operation
// comes last: its receipt ends the batch, even when an implicit edit belongs to
// a lexicographically later ID.
func (w *work) changed() ([]string, error) {
	var ids []string
	main := w.b.Op.EntityID
	for id, h := range w.heads {
		old := w.s.items[id]
		if old == h {
			continue
		}
		// Renaming a subtree can repair links outside the grant. Check both
		// sides of every implicit move before writing the journal.
		if root := w.b.Op.RestrictedFolder; root != "" && !w.ofIcon(h) && !w.ofTask(id) && (!nested(h.Path, root) || old != nil && !nested(old.Path, root)) {
			return nil, ErrOutside
		}
		if id != main {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	if w.heads[main] != w.s.items[main] {
		ids = append(ids, main)
	}
	return ids, nil
}

// ofTask tells whether a scheduled task has only made Folio correct a link in this
// note. The owner agreed to what the task writes, and a new note can have a name that
// links elsewhere already use.
func (w *work) ofTask(id string) bool {
	return w.b.Source == SourceTask && id != w.b.Op.EntityID && w.corrected[id] && w.heads[id].Path == w.s.items[id].Path
}

// record completes the new head of an entry and adds it to the batch.
func (w *work) record(id string) error {
	h, old := w.heads[id], w.s.items[id]
	// Keep a recursive deletion together in the tree and change feed.
	// Older tombstones without a group retain the stamp-based fallback.
	if !h.Deleted {
		h.TrashGroup = ""
	} else if h.LifeAt == w.stamp {
		h.TrashGroup = w.b.Op.OpID
	}
	if h.Kind == KindNote && (old == nil || old.Text != h.Text) {
		if !validNote(h.Text) {
			return reject("resulting note exceeds size limit")
		}
		var err error
		if h.Hash, err = w.s.saveText(h.Text); err != nil {
			return err
		}
		h.Size = int64(len(h.Text))
	}
	if old == nil || old.Hash != h.Hash {
		h.Width, h.Height = 0, 0
	}
	w.s.measure(h)
	// An edit that arrives late can be older than what is here.
	if old != nil && old.Hash != h.Hash && !w.corrected[id] && w.stamp.At.After(old.EditedAt) {
		h.EditedAt = w.stamp.At
	}
	h.DeletedAt = time.Time{}
	if h.Deleted {
		h.DeletedAt = h.LifeAt.At
	}
	w.b.Changes = append(w.b.Changes, change{h, w.summary[id], w.alternative[id]})
	return nil
}

// files are the paths and tokens of the whole vault after the change.
func (w *work) files() map[string]string {
	files := map[string]string{}
	for _, h := range w.heads {
		if !h.Deleted {
			files[h.Path] = diskToken(h)
		}
	}
	return files
}

// deltas are the files to change for some entries.
func (w *work) deltas(ids []string) []delta {
	before, after := map[string]string{}, map[string]string{}
	for _, id := range ids {
		if old := w.s.items[id]; old != nil && !old.Deleted {
			before[old.Path] = diskToken(old)
		}
		if h := w.heads[id]; !h.Deleted {
			after[h.Path] = diskToken(h)
		}
	}
	return diff(before, after)
}

func diff(before, after map[string]string) []delta {
	var out []delta
	for p, token := range before {
		if after[p] != token {
			out = append(out, delta{p, token, after[p]})
		}
	}
	for p, token := range after {
		if _, ok := before[p]; !ok {
			out = append(out, delta{p, "", token})
		}
	}
	slices.SortFunc(out, func(a, b delta) int { return strings.Compare(a.Path, b.Path) })
	return out
}
