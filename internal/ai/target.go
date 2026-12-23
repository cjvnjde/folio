package ai

import (
	"errors"
	"fmt"
	"strings"

	"folio/internal/merge"
	"folio/internal/vault"
)

const (
	// A longer target is not sent. The model reads it with the page tools.
	wholeScopeBytes = 24 << 10
	discussionBytes = 8192
	maxPassages     = 16
)

// A region is text the model may edit. Its offset stays on the server.
type region struct {
	ID   string `json:"regionId"`
	Text string `json:"text"`
	from int
}

// selectTarget narrows the work to the selection of the request, if it has
// one. Several passages are handled by showTarget instead.
func (w *work) selectTarget(doc vault.Document) error {
	if len(w.Passages) == 1 {
		// Keep the existing selection window and long-selection tools.
		p := w.Passages[0]
		if p.ID < 1 {
			return errRequest
		}
		w.Selection = &Selection{From: &p.From, To: p.To, Quote: p.Quote}
	}
	if w.Selection == nil {
		return nil
	}
	if w.Selection.From == nil {
		return errSnapshot
	}
	text, from, to := *w.Text, *w.Selection.From, w.Selection.To
	quote, ok := quoted(text, from, to, w.Selection.Quote)
	if !ok {
		return errSnapshot
	}
	before, err := merge.Slice(text, 0, from)
	if err != nil {
		return errSnapshot
	}
	w.scope, w.in.Selection = quote, true
	w.in.Before, w.in.After = right(before, 512), left(text[len(before)+len(quote):], 512)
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
	switch {
	case len(w.Passages) > 1:
		return w.showPassages()
	case len(w.scope) <= wholeScopeBytes:
		w.in.Editable = w.expose(w.scope, 0)
	default:
		w.in.Bytes = len(w.scope)
		w.in.Lines = 1 + strings.Count(strings.TrimSuffix(w.scope, "\n"), "\n")
	}
	return nil
}

func (w *work) showPassages() error {
	total := 0
	for _, p := range w.Passages {
		label := fmt.Sprintf("@selection:%d", p.ID)
		if p.ID < 1 || w.regions[label] != nil {
			return errRequest
		}
		quote, ok := quoted(*w.Text, p.From, p.To, p.Quote)
		if !ok {
			return errSnapshot
		}
		total += len(quote)
		if total > wholeScopeBytes {
			return errors.New("Select shorter passages or send one long selection at a time.")
		}
		r := &region{ID: label, Text: quote, from: p.From}
		w.in.Passages = append(w.in.Passages, r)
		w.regions[label] = r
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

// Only exact slices supplied to the provider become edit targets. Keep their
// absolute offsets server-side, even when the provider reads overlapping ranges.
func (w *work) expose(text string, start int) *region {
	from := units(w.scope[:start])
	if w.Selection != nil {
		from += *w.Selection.From
	}
	r := &region{ID: fmt.Sprintf("part-%d", len(w.regions)+1), Text: text, from: from}
	w.regions[r.ID] = r
	return r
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
	for start > 0 && len(messages)-start < 12 {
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
