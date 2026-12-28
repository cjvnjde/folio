package ai

import (
	"slices"
	"strings"

	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

// A draft is a note or text file as a run leaves it.
type draft struct {
	vault.Document
	saved string       // the text that the browser has
	edits []tools.Edit // of the saved text, in order. They never touch.
	// The discussions that the run changed or moved to another passage, by ID.
	discussed, moved map[string]bool
	deleted          []vault.Thread
	restored         []string // the older versions that it went back to
}

func newDraft(doc vault.Document) *draft {
	return &draft{Document: doc, saved: doc.Text, discussed: map[string]bool{}, moved: map[string]bool{}}
}

// apply replaces parts of the text as it is now.
func (d *draft) apply(edits []tools.Edit) {
	before := d.Text
	// From the end, so that the places of the others stay right.
	for _, e := range slices.Backward(edits) {
		d.edits = join(d.edits, d.Text, e)
		d.Text = d.Text[:e.From] + e.Text + d.Text[e.To:]
	}
	d.edits = slices.DeleteFunc(d.edits, func(e tools.Edit) bool { return d.saved[e.From:e.To] == e.Text })
	d.Threads = vault.FollowThreads(d.Threads, before, d.Text, d.Revision)
	d.Size = int64(len(d.Text))
}

// join adds a change of the current text to those of the saved one. It becomes
// one with each change that it touches.
func join(edits []tools.Edit, text string, e tools.Edit) []tools.Edit {
	var before, after []tools.Edit
	from, to := e.From, e.To // in the current text
	saved := e.Span
	shift := 0 // from the saved text to the current one
	for _, other := range edits {
		start := other.From + shift
		end := start + len(other.Text)
		shift = end - other.To
		switch {
		case end < e.From:
			before = append(before, other)
			saved.From, saved.To = e.From-shift, e.To-shift
		case start > e.To:
			after = append(after, other)
		default:
			if start < from {
				from, saved.From = start, other.From
			}
			if saved.To = e.To - shift; end > e.To {
				to, saved.To = end, other.To
			}
		}
	}
	joined := tools.Edit{Span: saved, Text: text[from:e.From] + e.Text + text[e.To:to]}
	return append(append(before, joined), after...)
}

// changed are the edits with only what is new in them. A word that changed doesn't
// take its whole sentence along.
func (d *draft) changed() []tools.Edit {
	edits := make([]tools.Edit, len(d.edits))
	for i, e := range d.edits {
		edits[i] = tools.Difference(d.saved[e.From:e.To], e.Text)
		edits[i].From, edits[i].To = edits[i].From+e.From, edits[i].To+e.From
	}
	return edits
}

// crossed tells whether an edit goes across an end of a part of the saved text.
func (d *draft) crossed(s tools.Span) bool {
	return slices.ContainsFunc(d.changed(), func(e tools.Edit) bool {
		return e.From < s.To && e.To > s.From && (e.From < s.From || e.To > s.To)
	})
}

// now is where a part of the saved text is in the current one, with what was
// put at its ends. When an edit goes across one of its ends, all that came with
// that edit belongs to it.
func (d *draft) now(s tools.Span) tools.Span {
	edits := d.changed()
	for _, e := range edits {
		if e.From < s.To && e.To > s.From {
			s = tools.Span{From: min(s.From, e.From), To: max(s.To, e.To)}
		}
	}
	out := s
	for _, e := range edits {
		grown := len(e.Text) - (e.To - e.From)
		if e.From < s.From && e.To <= s.From {
			out.From += grown
		}
		if e.To <= s.To {
			out.To += grown
		}
	}
	return out
}

// proposed are the changes of the saved text as the browser counts it.
func (d *draft) proposed() []ProposedEdit {
	var out []ProposedEdit
	at, units := 0, 0
	if d.Kind == vault.KindAsset && strings.HasPrefix(d.saved, "\ufeff") {
		units-- // The browser leaves the byte order mark of a file out of its text.
	}
	for _, e := range d.edits {
		units += offset.UTF16(d.saved[at:e.From])
		old := d.saved[e.From:e.To]
		out = append(out, ProposedEdit{From: units, To: units + offset.UTF16(old), Expected: old, Replacement: e.Text})
		at, units = e.To, units+offset.UTF16(old)
	}
	return out
}

// compared are the passages that differ from the saved text, for the owner to read.
// Whole lines tell more than the few letters that an edit can be about.
func (d *draft) compared() []TextChange {
	lineEnd := func(at int) int {
		if n := strings.IndexByte(d.saved[at:], '\n'); n >= 0 {
			return at + n
		}
		return len(d.saved)
	}
	var out []TextChange
	for i := 0; i < len(d.edits); {
		from := strings.LastIndexByte(d.saved[:d.edits[i].From], '\n') + 1
		at, end := from, d.edits[i].From
		var after strings.Builder
		// Edits of the same line, or of the next one, are one passage.
		for ; i < len(d.edits) && d.edits[i].From <= end+1; i++ {
			e := d.edits[i]
			after.WriteString(d.saved[at:e.From])
			after.WriteString(e.Text)
			at, end = e.To, lineEnd(e.To)
		}
		after.WriteString(d.saved[at:end])
		out = append(out, TextChange{Before: d.saved[from:end], After: after.String()})
	}
	return out
}
