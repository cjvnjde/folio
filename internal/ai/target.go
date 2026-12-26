package ai

import (
	"fmt"
	"strings"
	"unicode/utf8"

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
}

// A quotedPart is text of a file that the owner selected there.
type quotedPart struct {
	ID   string `json:"id"`
	Path string `json:"path,omitempty"`
	Page int    `json:"page,omitzero"`
	Text string `json:"text"`
}

// inPage are the passages of the page. The others are from files.
func (q RunRequest) inPage() []Passage {
	var own []Passage
	for _, p := range q.Passages {
		if p.File == "" {
			own = append(own, p)
		}
	}
	return own
}

// quoteFiles puts what the owner selected in files in the input. Nothing of it can be
// changed, so it has no place.
func (w *work) quoteFiles() error {
	total := 0
	for _, p := range w.Passages {
		if p.File == "" {
			continue
		}
		if p.ID < 1 || p.Page < 0 || !vault.ValidID(p.File) || strings.TrimSpace(p.Quote) == "" || !utf8.ValidString(p.Quote) {
			return errRequest
		}
		if total += len(p.Quote); total > wholeScopeBytes {
			return errPassages
		}
		quote := quotedPart{ID: fmt.Sprintf("@selection:%d", p.ID), Page: p.Page, Text: p.Quote}
		if entry, ok := w.staged.Lookup(p.File); ok {
			quote.Path = entry.Path
		}
		w.in.Quotes = append(w.in.Quotes, quote)
	}
	return nil
}

// selectTarget narrows the work to the selection of the request, if it has
// one. Several passages are handled by showTarget instead.
func (w *work) selectTarget(doc vault.Document) error {
	if own := w.inPage(); len(own) == 1 {
		// Keep the existing selection window and long-selection tools.
		p := own[0]
		if p.ID < 1 {
			return errRequest
		}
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
	w.scope, w.in.Selection = quote, true
	w.spans = []tools.Span{{From: len(before), To: len(before) + len(quote)}}
	w.in.Before, w.in.After = offset.Right(before, 512), offset.Left(text[len(before)+len(quote):], 512)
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
	w.in.Editable = &part{Text: &w.scope}
	if w.Selection != nil {
		w.in.Editable.From = w.Selection.From
	}
	if len(w.scope) > wholeScopeBytes {
		w.in.Editable.Text = nil
		w.in.Editable.To = w.in.Editable.From + offset.UTF16(w.scope)
		w.in.Editable.Lines = 1 + strings.Count(strings.TrimSuffix(w.scope, "\n"), "\n")
	}
	return nil
}

func (w *work) showPassages(passages []Passage) error {
	total := 0
	seen := map[int]bool{}
	for _, p := range passages {
		if p.ID < 1 || seen[p.ID] {
			return errRequest
		}
		seen[p.ID] = true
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
		w.in.Passages = append(w.in.Passages, part{ID: fmt.Sprintf("@selection:%d", p.ID), From: p.From, Text: &quote})
		w.spans = append(w.spans, tools.Span{From: len(before), To: len(before) + len(quote)})
	}
	w.in.Selection = true
	w.scope = ""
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
