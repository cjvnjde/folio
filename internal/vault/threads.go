package vault

import (
	"cmp"
	"errors"
	"maps"
	"slices"
	"strings"

	"folio/internal/merge"
)

type threadClock struct{ Status, Anchor, Reply merge.Stamp }

func threadAt(ts []Thread, id string) int {
	return slices.IndexFunc(ts, func(t Thread) bool { return t.ID == id })
}
func sortThreads(ts []Thread) {
	slices.SortFunc(ts, func(a, b Thread) int { return cmp.Or(cmp.Compare(a.From, b.From), strings.Compare(a.ID, b.ID)) })
}
func mapAnchor(t *Thread, before, after string, rev int64) {
	if t.Status == "detached" {
		return
	}
	from, to, ok := merge.Reanchor(before, after, t.From, t.To, t.Quote, t.Prefix, t.Suffix)
	if !ok {
		t.Status = "detached"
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
	if h.Kind != "note" || in == nil || !ValidID(in.ID) || in.DocumentID != "" && in.DocumentID != h.ID {
		return errors.New("invalid passage thread")
	}
	if in.Status != "open" && in.Status != "resolved" && in.Status != "detached" {
		return errors.New("invalid thread status")
	}
	h.Threads = slices.Clone(h.Threads)
	h.ThreadClocks = maps.Clone(h.ThreadClocks)
	if h.ThreadClocks == nil {
		h.ThreadClocks = map[string]threadClock{}
	}
	clock := h.ThreadClocks[in.ID]
	baseClock := w.origin.ThreadClocks[in.ID]
	i := threadAt(h.Threads, in.ID)
	newThread := i < 0
	if newThread {
		i = len(h.Threads)
		h.Threads = append(h.Threads, Thread{ID: in.ID, DocumentID: h.ID, Status: "open"})
	}
	t := &h.Threads[i]
	var origin Thread
	if j := threadAt(w.origin.Threads, in.ID); j >= 0 {
		origin = w.origin.Threads[j]
	}
	changeAnchor := newThread || in.Quote != "" && (origin.From != in.From || origin.To != in.To || origin.Quote != in.Quote || origin.Status == "detached" && in.Status == "open")
	if changeAnchor && w.wins(clock.Anchor, baseClock.Anchor) {
		var base string
		if w.b.Source == "git" && in.Status == "detached" && in.Quote != "" {
			t.BaseRevision = in.BaseRevision
		} else {
			var err error
			base, err = w.textBase()
			if err != nil {
				return errors.New("missing thread source revision")
			}
			quote, err := merge.Slice(base, in.From, in.To)
			if err != nil || quote == "" || quote != in.Quote {
				return errors.New("passage does not match the source range")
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
	known := map[string]Message{}
	for _, m := range t.Messages {
		known[m.ID] = m
	}
	replied := false
	for _, m := range in.Messages {
		if m.ID == "" || len(m.ID) > 256 || m.Author == "" || strings.TrimSpace(m.Text) == "" {
			return errors.New("invalid thread message")
		}
		if existing, ok := known[m.ID]; ok {
			if existing.Text != m.Text || existing.Author != m.Author {
				return errors.New("message ID reused")
			}
			continue
		}
		if m.At.IsZero() {
			m.At = w.stamp.At
		}
		if !replied {
			t.Messages = slices.Clone(t.Messages)
		}
		replied = true
		known[m.ID] = m
		t.Messages = append(t.Messages, m)
	}
	if len(t.Messages) == 0 {
		return errors.New("a thread needs a message")
	}
	if replied {
		slices.SortFunc(t.Messages, func(a, b Message) int { return cmp.Or(a.At.Compare(b.At), strings.Compare(a.ID, b.ID)) })
		if w.wins(clock.Reply, baseClock.Reply) {
			clock.Reply = w.stamp
		}
	}
	// A reply can undo a resolution, but sending an old thread snapshot cannot
	// undo a newer status change or silently reattach a detached quote.
	if t.Status != "detached" && w.wins(clock.Status, baseClock.Status) {
		if newThread || in.Status != origin.Status {
			if in.Status != "resolved" || w.wins(clock.Reply, baseClock.Reply) || clock.Reply == w.stamp {
				t.Status = in.Status
				clock.Status = w.stamp
			}
		} else if replied {
			t.Status = "open"
			clock.Status = w.stamp
		}
	}
	if w.stamp.At.After(t.UpdatedAt) {
		t.UpdatedAt = w.stamp.At
	}
	h.ThreadClocks[t.ID] = clock
	sortThreads(h.Threads)
	return nil
}
