package vault

import (
	"cmp"
	"errors"
	"maps"
	"slices"
	"strings"

	"folio/internal/merge"
)

type threadClock struct {
	Status, Anchor, Reply merge.Stamp
	Edits                 map[string]merge.Stamp `json:",omitempty"`
	Deleted               bool                   `json:",omitempty"`
}

func threadAt(ts []Thread, id string) int {
	return slices.IndexFunc(ts, func(t Thread) bool { return t.ID == id })
}
func sortThreads(ts []Thread) {
	slices.SortFunc(ts, func(a, b Thread) int { return cmp.Or(cmp.Compare(a.From, b.From), strings.Compare(a.ID, b.ID)) })
}
func mapAnchor(t *Thread, before, after string, rev int64) {
	if t.Status == ThreadStatusDetached {
		return
	}
	from, to, ok := merge.Reanchor(before, after, t.From, t.To, t.Quote, t.Prefix, t.Suffix)
	if !ok {
		if t.Status == ThreadStatusResolved {
			return
		}
		t.Status = ThreadStatusDetached
		return
	}
	t.From = from
	t.To = to
	t.BaseRevision = rev
}
func mapThreads(h *item, before string) {
	h.Threads = slices.Clone(h.Threads)
	for i := range h.Threads {
		mapAnchor(&h.Threads[i], before, h.Text, h.Revision)
	}
	sortThreads(h.Threads)
}
func (w *work) thread(h *item, in *Thread) error {
	if h.Kind != KindNote || in == nil || !ValidID(in.ID) || in.DocumentID != "" && in.DocumentID != h.ID {
		return reject("invalid passage thread")
	}
	if in.Status != ThreadStatusOpen && in.Status != ThreadStatusResolved && in.Status != ThreadStatusDetached {
		return reject("invalid thread status")
	}
	h.Threads = slices.Clone(h.Threads)
	h.ThreadClocks = maps.Clone(h.ThreadClocks)
	if h.ThreadClocks == nil {
		h.ThreadClocks = map[string]threadClock{}
	}
	clock := h.ThreadClocks[in.ID]
	baseClock := w.origin.ThreadClocks[in.ID]
	i := threadAt(h.Threads, in.ID)
	// Keep a tombstone in the revision, not in the portable discussion.
	// A late reply or a stale offline snapshot cannot resurrect a deleted ID.
	if clock.Deleted {
		return nil
	}
	if w.b.Op.DeleteThread {
		if i >= 0 {
			h.Threads = slices.Delete(h.Threads, i, i+1)
		}
		h.ThreadClocks[in.ID] = threadClock{Deleted: true}
		return nil
	}
	editID := w.b.Op.EditMessageID
	if editID != "" {
		if i < 0 || !slices.ContainsFunc(in.Messages, func(m Message) bool { return m.ID == editID }) {
			return reject("unknown comment")
		}
	}
	newThread := i < 0
	if newThread {
		i = len(h.Threads)
		h.Threads = append(h.Threads, Thread{ID: in.ID, DocumentID: h.ID, Status: ThreadStatusOpen})
	}
	t := &h.Threads[i]
	var origin Thread
	if j := threadAt(w.origin.Threads, in.ID); j >= 0 {
		origin = w.origin.Threads[j]
	}
	changeAnchor := newThread || in.Quote != "" && (origin.From != in.From || origin.To != in.To || origin.Quote != in.Quote || origin.Status == ThreadStatusDetached && in.Status == ThreadStatusOpen)
	if changeAnchor && w.wins(clock.Anchor, baseClock.Anchor) {
		var base string
		if w.b.Source == SourceGit && (in.Status == ThreadStatusDetached || in.Status == ThreadStatusResolved) && in.Quote != "" {
			t.BaseRevision = in.BaseRevision
		} else {
			var err error
			base, err = w.textBase()
			if errors.Is(err, ErrNotFound) {
				return reject("missing thread source revision")
			}
			if err != nil {
				return err
			}
			quote, err := merge.Slice(base, in.From, in.To)
			if err != nil || quote == "" || quote != in.Quote {
				return reject("passage does not match the source range")
			}
		}
		t.From = in.From
		t.To = in.To
		t.Quote = in.Quote
		t.Visible = in.Visible
		t.Prefix = in.Prefix
		t.Suffix = in.Suffix
		t.Status = in.Status
		mapAnchor(t, base, h.Text, h.Revision)
		clock.Anchor = w.stamp
	}
	known := make(map[string]int, len(t.Messages))
	for i, m := range t.Messages {
		known[m.ID] = i
	}
	replied, edited := false, false
	for _, m := range in.Messages {
		if m.ID == "" || len(m.ID) > 256 || m.Author == "" || strings.TrimSpace(m.Text) == "" {
			return reject("invalid thread message")
		}
		if j, ok := known[m.ID]; ok {
			existing := t.Messages[j]
			if existing.Author != m.Author {
				return reject("message ID reused")
			}
			if existing.Text == m.Text {
				continue
			}
			current, hasEdit := clock.Edits[m.ID]
			if w.b.Source != SourceGit && m.ID != editID {
				if !hasEdit {
					return reject("message ID reused")
				}
				continue // a reply carrying an older copy of this message
			}
			if m.Author == "ai" {
				return reject("cannot edit an assistant reply")
			}
			if w.b.Source == SourceGit && hasEdit && !merge.Later(w.stamp, current) ||
				!w.wins(current, baseClock.Edits[m.ID]) {
				continue
			}
			if !edited {
				if !replied {
					t.Messages = slices.Clone(t.Messages)
				}
				clock.Edits = maps.Clone(clock.Edits)
				if clock.Edits == nil {
					clock.Edits = map[string]merge.Stamp{}
				}
				edited = true
			}
			t.Messages[j].Text = m.Text
			clock.Edits[m.ID] = w.stamp
			continue
		}
		if m.ID == editID {
			return reject("unknown comment")
		}
		if m.At.IsZero() {
			m.At = w.stamp.At
		}
		if !replied && !edited {
			t.Messages = slices.Clone(t.Messages)
		}
		replied = true
		known[m.ID] = len(t.Messages)
		t.Messages = append(t.Messages, m)
	}
	if len(t.Messages) == 0 {
		return reject("a thread needs a message")
	}
	if replied {
		slices.SortFunc(t.Messages, func(a, b Message) int { return cmp.Or(a.At.Compare(b.At), strings.Compare(a.ID, b.ID)) })
		if w.wins(clock.Reply, baseClock.Reply) {
			clock.Reply = w.stamp
		}
	}
	wasResolved := t.Status == ThreadStatusResolved
	// A reply can undo a resolution, but sending an old thread snapshot cannot
	// undo a newer status change or silently reattach a detached quote.
	if (t.Status != ThreadStatusDetached || in.Status == ThreadStatusResolved) && w.wins(clock.Status, baseClock.Status) {
		if newThread || in.Status != origin.Status {
			if in.Status != ThreadStatusResolved || w.wins(clock.Reply, baseClock.Reply) || clock.Reply == w.stamp {
				t.Status = in.Status
				clock.Status = w.stamp
			}
		} else if replied {
			t.Status = ThreadStatusOpen
			clock.Status = w.stamp
		}
	}
	// Reopening (including with a reply) cannot revive a missing anchor.
	if wasResolved && t.Status == ThreadStatusOpen {
		if quote, err := merge.Slice(h.Text, t.From, t.To); err != nil || quote != t.Quote {
			t.Status = ThreadStatusDetached
		}
	}
	if w.stamp.At.After(t.UpdatedAt) {
		t.UpdatedAt = w.stamp.At
	}
	h.ThreadClocks[t.ID] = clock
	sortThreads(h.Threads)
	return nil
}
