package vault

import (
	"cmp"
	"errors"
	"maps"
	"slices"
	"strings"

	"folio/internal/links"
	"folio/internal/merge"
	"folio/internal/offset"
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
	h.Threads = FollowThreads(h.Threads, before, h.Text, h.Revision)
}

// FollowThreads returns the threads of a note after its text changed. They stay
// with their passages, and one whose passage is gone is detached.
func FollowThreads(threads []Thread, before, after string, revision int64) []Thread {
	threads = slices.Clone(threads)
	for i := range threads {
		mapAnchor(&threads[i], before, after, revision)
	}
	sortThreads(threads)
	return threads
}

// followLinks is FollowThreads for a text in which only links were corrected.
func followLinks(threads []Thread, before, after string, changes []links.Change, revision int64) []Thread {
	threads = slices.Clone(threads)
	for i := range threads {
		followLink(&threads[i], before, after, changes, revision)
	}
	sortThreads(threads)
	return threads
}

// followLink keeps a thread on its passage also when a link in it was corrected. The
// quote has the new link then.
func followLink(t *Thread, before, after string, changes []links.Change, revision int64) {
	quote, err := merge.Slice(before, t.From, t.To)
	if err != nil || quote != t.Quote || t.Status == ThreadStatusDetached {
		mapAnchor(t, before, after, revision)
		return
	}
	from, _ := offset.Bytes(before, t.From)
	to := from + len(quote)
	start, end := from, to
	for _, c := range changes {
		grown := len(c.Text) - (c.To - c.From)
		switch {
		case c.From >= to:
		case c.To <= from:
			start += grown
			end += grown
		case c.From >= from && c.To <= to:
			end += grown
		default: // the passage has only a part of the link
			mapAnchor(t, before, after, revision)
			return
		}
	}
	t.Quote = after[start:end]
	if t.Visible == quote {
		t.Visible = t.Quote
	}
	t.From = offset.UTF16(after[:start])
	t.To = t.From + offset.UTF16(t.Quote)
	t.BaseRevision = revision
}

// discussion is a change of one thread. In is what the client sent, origin and
// baseClock what it had seen, and thread and clock the current state.
type discussion struct {
	*work
	h                *item
	in               *Thread
	origin           Thread
	baseClock, clock threadClock
	thread           *Thread
	created, replied bool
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
	// Keep a tombstone in the revision, not in the portable discussion.
	// A late reply or a stale offline snapshot cannot resurrect a deleted ID.
	if h.ThreadClocks[in.ID].Deleted {
		return nil
	}
	i := threadAt(h.Threads, in.ID)
	if w.b.Op.DeleteThread {
		if i >= 0 {
			h.Threads = slices.Delete(h.Threads, i, i+1)
		}
		h.ThreadClocks[in.ID] = threadClock{Deleted: true}
		return nil
	}
	if id := w.b.Op.EditMessageID; id != "" && (i < 0 || !slices.ContainsFunc(in.Messages, func(m Message) bool { return m.ID == id })) {
		return reject("unknown comment")
	}
	d := discussion{work: w, h: h, in: in, clock: h.ThreadClocks[in.ID], baseClock: w.origin.ThreadClocks[in.ID]}
	if i < 0 {
		d.created = true
		i = len(h.Threads)
		h.Threads = append(h.Threads, Thread{ID: in.ID, DocumentID: h.ID, Status: ThreadStatusOpen})
	}
	d.thread = &h.Threads[i]
	if j := threadAt(w.origin.Threads, in.ID); j >= 0 {
		d.origin = w.origin.Threads[j]
	}
	if err := d.anchor(); err != nil {
		return err
	}
	if err := d.messages(); err != nil {
		return err
	}
	d.status()
	if w.stamp.At.After(d.thread.UpdatedAt) {
		d.thread.UpdatedAt = w.stamp.At
	}
	h.ThreadClocks[in.ID] = d.clock
	sortThreads(h.Threads)
	return nil
}

// anchor moves the thread to the passage that the client chose, unless someone
// else moved it later.
func (d *discussion) anchor() error {
	in, t := d.in, d.thread
	moved := d.origin.From != in.From || d.origin.To != in.To || d.origin.Quote != in.Quote ||
		d.origin.Status == ThreadStatusDetached && in.Status == ThreadStatusOpen
	if !d.created && (in.Quote == "" || !moved) || !d.wins(d.clock.Anchor, d.baseClock.Anchor) {
		return nil
	}
	var base string
	if d.b.Source == SourceGit && in.Status != ThreadStatusOpen && in.Quote != "" {
		t.BaseRevision = in.BaseRevision
	} else {
		var err error
		if base, err = d.passageBase(); err != nil {
			return err
		}
	}
	t.From, t.To = in.From, in.To
	t.Quote, t.Visible, t.Prefix, t.Suffix = in.Quote, in.Visible, in.Prefix, in.Suffix
	t.Status = in.Status
	base, err := d.repairPassage(d.h, t, base)
	if err != nil {
		return err
	}
	mapAnchor(t, base, d.h.Text, d.h.Revision)
	d.clock.Anchor = d.stamp
	return nil
}

// passageBase returns the text that the client's offsets belong to.
func (d *discussion) passageBase() (string, error) {
	base, err := d.textBase()
	if errors.Is(err, ErrNotFound) {
		return "", reject("missing thread source revision")
	}
	if err != nil {
		return "", err
	}
	quote, err := merge.Slice(base, d.in.From, d.in.To)
	if err != nil || quote == "" || quote != d.in.Quote {
		return "", reject("passage does not match the source range")
	}
	return base, nil
}

// messages adds the replies that the thread doesn't have yet, and edits one.
func (d *discussion) messages() error {
	t := d.thread
	t.Messages = slices.Clone(t.Messages)
	known := make(map[string]int, len(t.Messages))
	for i, m := range t.Messages {
		known[m.ID] = i
	}
	for _, m := range d.in.Messages {
		if m.ID == "" || len(m.ID) > 256 || m.Author == "" || strings.TrimSpace(m.Text) == "" {
			return reject("invalid thread message")
		}
		if i, ok := known[m.ID]; ok {
			if err := d.editMessage(&t.Messages[i], m); err != nil {
				return err
			}
			continue
		}
		if m.ID == d.b.Op.EditMessageID {
			return reject("unknown comment")
		}
		if m.At.IsZero() {
			m.At = d.stamp.At
		}
		d.replied = true
		known[m.ID] = len(t.Messages)
		t.Messages = append(t.Messages, m)
	}
	if len(t.Messages) == 0 {
		return reject("a thread needs a message")
	}
	if d.replied {
		slices.SortFunc(t.Messages, func(a, b Message) int { return cmp.Or(a.At.Compare(b.At), strings.Compare(a.ID, b.ID)) })
		if d.wins(d.clock.Reply, d.baseClock.Reply) {
			d.clock.Reply = d.stamp
		}
	}
	return nil
}

// editMessage takes the text of a message that the thread has already. Only Git
// sync may change one without naming it.
func (d *discussion) editMessage(current *Message, m Message) error {
	if current.Author != m.Author {
		return reject("message ID reused")
	}
	if current.Text == m.Text {
		return nil
	}
	edited, wasEdited := d.clock.Edits[m.ID]
	git := d.b.Source == SourceGit
	if !git && m.ID != d.b.Op.EditMessageID {
		if !wasEdited {
			return reject("message ID reused")
		}
		return nil // a reply carrying an older copy of this message
	}
	if m.Author == "ai" {
		return reject("cannot edit an assistant reply")
	}
	if git && wasEdited && !merge.Later(d.stamp, edited) || !d.wins(edited, d.baseClock.Edits[m.ID]) {
		return nil
	}
	current.Text = m.Text
	d.clock.Edits = maps.Clone(d.clock.Edits)
	if d.clock.Edits == nil {
		d.clock.Edits = map[string]merge.Stamp{}
	}
	d.clock.Edits[m.ID] = d.stamp
	return nil
}

// status resolves or reopens the thread. A reply can undo a resolution, but
// sending an old thread snapshot cannot undo a newer status change or silently
// reattach a detached quote.
func (d *discussion) status() {
	in, t := d.in, d.thread
	if t.Status == ThreadStatusDetached && in.Status != ThreadStatusResolved || !d.wins(d.clock.Status, d.baseClock.Status) {
		return
	}
	was := t.Status
	switch {
	case d.created || in.Status != d.origin.Status:
		if in.Status == ThreadStatusResolved && !d.wins(d.clock.Reply, d.baseClock.Reply) && d.clock.Reply != d.stamp {
			return // someone replied after this client resolved it
		}
		t.Status = in.Status
	case d.replied:
		t.Status = ThreadStatusOpen
	default:
		return
	}
	d.clock.Status = d.stamp
	// Reopening (including with a reply) cannot revive a missing anchor.
	if was == ThreadStatusResolved && t.Status == ThreadStatusOpen {
		if quote, err := merge.Slice(d.h.Text, t.From, t.To); err != nil || quote != t.Quote {
			t.Status = ThreadStatusDetached
		}
	}
}
