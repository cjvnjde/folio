package vault

import (
	"maps"
	"path"
	"time"

	"folio/internal/merge"
)

// work is a change under way. It copies the heads that it changes, so that
// nobody sees them before publish has written the files.
type work struct {
	s     *Store
	heads map[string]*item
	b     batch
	stamp merge.Stamp

	// What the client knew when it made the change. See base.
	origin      *item
	seen        int64 // the cursor of the paths that it knew, or 0
	parentStamp merge.Stamp

	summary     map[string]string  // by entry: what a merge decided, for people
	alternative map[string]string  // by entry: the hash of the version that lost
	corrected   map[string]bool    // by entry: only links to moved files changed
	sizes       map[string][]*size // by note, as far as they were needed: see sizes.go
}

func (s *Store) begin(o Operation, digest string) *work {
	now := time.Now().UTC()
	at, estimated := editedAt(o, now)
	b := batch{Op: o, Source: o.Source, Digest: digest, Received: now, At: at, Estimated: estimated}
	// The journal keeps their hashes.
	b.Op.Text = ""
	b.Op.Data = nil
	b.Op.BaseText = nil
	return &work{
		s:           s,
		heads:       maps.Clone(s.items),
		b:           b,
		seen:        max(0, o.Seen),
		stamp:       merge.Stamp{At: at, Device: o.DeviceID, Seq: o.DeviceSequence},
		summary:     map[string]string{},
		alternative: map[string]string{},
		corrected:   map[string]bool{},
		sizes:       map[string][]*size{},
	}
}

// editedAt corrects the time of a change by the clock of the device. It is an
// estimate when the device can't know it or claims a time in the future.
func editedAt(o Operation, now time.Time) (at time.Time, estimated bool) {
	if o.EditedAt.IsZero() {
		return now, true
	}
	limit := day.Milliseconds()
	at = o.EditedAt.UTC()
	estimated = o.Source == SourceExternal || o.Source == SourceGit
	if o.ClockOffsetMs >= -limit && o.ClockOffsetMs <= limit {
		at = at.Add(time.Duration(o.ClockOffsetMs) * time.Millisecond)
	} else {
		estimated = true
	}
	if at.After(now.Add(time.Minute)) {
		return now, true
	}
	return at, estimated
}

func (w *work) add(id, p string, kind Kind) *item {
	h := &item{Entry: Entry{ID: id, Path: p, Kind: kind, Revision: 1, EditedAt: w.stamp.At}, Name: path.Base(p), NameAt: w.stamp, ParentAt: w.stamp, LifeAt: w.stamp, ContentAt: w.stamp, UpdatedAt: w.stamp.At}
	w.heads[id] = h
	return h
}

// touch returns a head that this change may modify.
func (w *work) touch(id string) *item {
	h := w.heads[id]
	if h != w.s.items[id] {
		return h
	}
	n := *h
	n.Revision++
	n.BranchFrom = 0
	n.UpdatedAt = w.stamp.At
	w.heads[id] = &n
	return &n
}

// explain adds to what the history says about this change of an entry.
func (w *work) explain(id, text string) {
	if text != "" {
		if w.summary[id] != "" {
			w.summary[id] += "; "
		}
		w.summary[id] += text
	}
}

// wins tells whether this change of a field beats the current one. It does when
// the client had seen that one, or made it itself, or changed the field later.
func (w *work) wins(current, base merge.Stamp) bool {
	return current == base || current == w.parentStamp || current.Device == w.stamp.Device && current.Seq < w.stamp.Seq || merge.Later(w.stamp, current)
}
