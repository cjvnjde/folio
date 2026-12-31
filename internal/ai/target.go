package ai

import (
	"cmp"
	"slices"
	"strings"

	"folio/internal/merge"
	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

const (
	// A longer target is not sent. The model reads the parts that it needs.
	wholeScopeBytes = 24 << 10
	// The comments on a passage go along as a whole. This only bounds a request.
	discussionBytes = 256 << 10
	maxPassages     = 16

	aboutAnchors     = "Lines with anchored: true are tagged line#hash|. Edit with patch_note using start (and optional end) to replace/delete lines, after to insert new lines (omit start and expectedText), or expectedText for short inline edits. Never include line#hash| in replacement, prose, or citation quotes."
	aboutLongAnchors = "The note is too long to send inline. Use outline (gives line/endLine), grep, and read with fromLine/toLine and lines: true to get line#hash| anchors for patch_note (start/end to replace/delete, after to insert). Never include line#hash| in replacement or citation quotes."
)

var errPassages = requestError{400, "Select shorter passages or send one long selection at a time."}

// A part is text of the page that the model may change.
type part struct {
	// ID is the reference to it in the instruction, if there are several.
	ID   string `json:"id,omitempty"`
	From int    `json:"from"`
	// Text is absent when it is too long to send. Then To and Lines tell how much
	// there is.
	Text  *string `json:"text,omitzero"`
	To    int     `json:"to,omitzero"`
	Lines int     `json:"lines,omitzero"`
	// Anchored tells that each line of Text starts with "<line>#<hash>|".
	Anchored bool `json:"anchored,omitzero"`
	// Unchanged tells that the model has the whole page from earlier messages, and Changes
	// how it differs from what it has: sendOnce.
	Unchanged bool               `json:"unchanged,omitzero"`
	Changes   []merge.LineChange `json:"changes,omitempty"`
}

func anchoredPart(text string, startLine int) *part {
	if text == "" {
		return &part{Text: &text}
	}
	formatted := tools.FormatAnchored(text, startLine)
	return &part{Text: &formatted, Anchored: true}
}

// lineSpanAnchor reports whether [fromByte, toByte) aligns with full line
// boundaries of fullText, returning the 1-based start line if so.
func lineSpanAnchor(fullText string, fromByte, toByte int) (int, bool) {
	if fromByte > 0 && fullText[fromByte-1] != '\n' {
		return 0, false
	}
	if toByte < len(fullText) && fullText[toByte] != '\n' && fullText[toByte] != '\r' && (toByte == 0 || fullText[toByte-1] != '\n') {
		return 0, false
	}
	return 1 + strings.Count(fullText[:fromByte], "\n"), true
}

// inPage are the passages of the page. The others are from files and from other notes.
func (q RunRequest) inPage() []Passage {
	return q.inPageFor(q.noteID(), false)
}

func (q RunRequest) inPageFor(note string, folder bool) []Passage {
	var own []Passage
	for _, p := range q.Passages {
		if p.File != "" {
			continue
		}
		owner := q.DocumentID
		if folder {
			owner = note
		}
		if cmp.Or(p.Note, owner) == note {
			own = append(own, p)
		}
	}
	return own
}

func (w *work) inPage() []Passage {
	if !w.onPage() {
		return nil
	}
	return w.RunRequest.inPageFor(w.page, w.onFolder())
}

// selectTarget narrows the work to the selection of the request, if it has
// one. Several passages are handled by showTarget instead.
func (w *work) selectTarget(doc vault.Document) error {
	if own := w.inPage(); len(own) == 1 {
		// Keep the existing selection window and long-selection tools.
		p := own[0]
		w.Selection = &Selection{From: p.From, To: p.To, Quote: p.Quote}
	}
	if w.Selection == nil {
		return nil
	}
	text, from, to := w.Text, w.Selection.From, w.Selection.To
	quote, ok := quoted(text, from, to, w.Selection.Quote)
	if !ok {
		return errSnapshot
	}
	before, err := merge.Slice(text, 0, from)
	if err != nil {
		return errSnapshot
	}
	// A comment is about its passage, but it can change the rest of the page too.
	w.scope, w.in.Selection = quote, w.ThreadID == ""
	w.spans = []tools.Span{{From: len(before), To: len(before) + len(quote)}}
	w.in.Before, w.in.After = offset.Right(before, 512), offset.Left(text[len(before)+len(quote):], 512)
	w.showWholePage()
	if w.ThreadID == "" {
		return nil
	}
	thread, ok := threadFor(doc, w.ThreadID, text, from, to, quote)
	if !ok {
		return errSnapshot
	}
	messages := thread.Messages
	if n := len(messages); n > 0 && messages[n-1].Author != "ai" && messages[n-1].Text == w.Prompt {
		messages = messages[:n-1]
	}
	w.discussion(messages)
	return nil
}

// showTarget puts the text to change in the input, or only its size when it
// is too long to send.
func (w *work) showTarget() error {
	if own := w.inPage(); len(own) > 1 {
		return w.showPassages(own)
	}
	if len(w.scope) > wholeScopeBytes {
		w.in.Editable = &part{
			To:    offset.UTF16(w.scope),
			Lines: 1 + strings.Count(strings.TrimSuffix(w.scope, "\n"), "\n"),
		}
		if w.Selection != nil {
			w.in.Editable.From = w.Selection.From
			w.in.Editable.To += w.Selection.From
		}
		w.in.AboutAnchors = aboutLongAnchors
		return nil
	}
	if w.Selection != nil {
		if len(w.spans) == 1 {
			if startLine, ok := lineSpanAnchor(w.Text, w.spans[0].From, w.spans[0].To); ok && w.scope != "" {
				w.in.Editable = anchoredPart(w.scope, startLine)
				w.in.Editable.From = w.Selection.From
				w.in.AboutAnchors = aboutAnchors
				return nil
			}
		}
		w.in.Editable = &part{From: w.Selection.From, Text: &w.scope}
		return nil
	}
	w.in.Editable = anchoredPart(w.scope, 1)
	if w.in.Editable.Anchored {
		w.in.AboutAnchors = aboutAnchors
	}
	return nil
}

// showWholePage adds the text around what is selected. The model finds a longer one with
// its tools.
func (w *work) showWholePage() {
	if len(w.Text) <= wholeScopeBytes && w.scope != w.Text {
		w.in.Whole = anchoredPart(w.Text, 1)
		if w.in.Whole.Anchored {
			w.in.AboutAnchors = aboutAnchors
		}
	}
}

func (w *work) showPassages(passages []Passage) error {
	total := 0
	for _, p := range passages {
		quote, ok := quoted(w.Text, p.From, p.To, p.Quote)
		if !ok {
			return errSnapshot
		}
		total += len(quote)
		if total > wholeScopeBytes {
			return errPassages
		}
		before, err := merge.Slice(w.Text, 0, p.From)
		if err != nil {
			return errSnapshot
		}
		w.in.Passages = append(w.in.Passages, part{ID: p.reference(), From: p.From, Text: &quote})
		w.spans = append(w.spans, tools.Span{From: len(before), To: len(before) + len(quote)})
	}
	slices.SortFunc(w.spans, func(a, b tools.Span) int {
		if a.From != b.From {
			return a.From - b.From
		}
		return a.To - b.To
	})
	w.in.Selection = true
	w.scope = ""
	w.showWholePage()
	return nil
}

// quoted returns the text between two offsets if it is what the browser saw.
func quoted(text string, from, to int, want string) (string, bool) {
	if from < 0 || to <= from {
		return "", false
	}
	quote, err := merge.Slice(text, from, to)
	return quote, err == nil && quote != "" && quote == want
}

func threadFor(doc vault.Document, id, text string, from, to int, quote string) (vault.Thread, bool) {
	for _, t := range doc.Threads {
		if t.ID != id || t.Status != vault.ThreadStatusOpen || t.DocumentID != doc.ID || t.Quote != quote {
			continue
		}
		a, b, ok := t.From, t.To, true
		if doc.Text != text {
			a, b, ok = merge.Reanchor(doc.Text, text, a, b, t.Quote, t.Prefix, t.Suffix)
		}
		return t, ok && a == from && b == to
	}
	return vault.Thread{}, false
}

// discussion adds the latest messages that fit, whole ones only.
func (w *work) discussion(messages []vault.Message) {
	start, remaining := len(messages), discussionBytes
	for start > 0 {
		n := len(messages[start-1].Text)
		if n > remaining {
			break
		}
		remaining -= n
		start--
	}
	if start > 0 {
		w.in.Omissions = append(w.in.Omissions, "Earlier discussion was omitted.")
	}
	for _, m := range messages[start:] {
		w.in.History = append(w.in.History, Remark{Author: m.Author, Text: m.Text})
	}
}
