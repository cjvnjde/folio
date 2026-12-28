package ai

import (
	"encoding/json/v2"
	"slices"
	"strings"

	"folio/internal/merge"
)

// A chat has each thing once: the page, the memory, the MCP servers and what the owner
// wrote for this place. A later message has only what changed since. So the provider reads
// the rest from its cache, and the chat doesn't fill with copies.

// had is what the model has from the messages before.
type had struct {
	rules
	page    *string // the text as the model knows it, or nil
	memory  []known
	servers []offered
}

// hadBefore reads that from the messages themselves. So it is right for each version of a
// chat, after a summary, and for a chat that goes on from its transcripts, which have only
// the rules.
func (w *work) hadBefore() (h had) {
	for _, t := range w.earlier {
		if t.summary != "" {
			h = had{}
			continue
		}
		h.read(t.transcript)
		if t.left != nil {
			h.page = t.left
		}
	}
	h.read(w.attempt.messages)
	return h
}

func (h *had) read(messages []message) {
	for _, m := range messages {
		var in input
		if m.Role != "user" || json.Unmarshal([]byte(m.text()), &in) != nil {
			continue
		}
		if len(in.Projects) > 0 || in.AboutProjects != "" {
			h.projects = in.Projects
		}
		if in.NoteInstructions != nil || in.AboutNote != "" {
			h.note = in.rules().note
		}
		if len(in.Servers) > 0 {
			h.servers = in.Servers
		}
		for _, line := range in.Memory {
			if at := slices.IndexFunc(h.memory, func(k known) bool { return k.ID == line.ID }); at >= 0 {
				h.memory[at] = line
			} else {
				h.memory = append(h.memory, line)
			}
		}
		h.memory = slices.DeleteFunc(h.memory, func(k known) bool { return slices.Contains(in.Forgotten, k.ID) })
		page := in.Whole
		if page == nil && !in.Selection {
			page = in.Editable
		}
		switch {
		case page == nil:
		case page.Text != nil:
			h.page = page.Text
		case len(page.Changes) > 0 && h.page != nil:
			text, ok := merge.Patch(*h.page, page.Changes)
			if h.page = &text; !ok {
				h.page = nil
			}
		}
	}
}

// sendOnce leaves out what the model has already from an earlier message, and says what
// changed.
func (w *work) sendOnce() {
	before := w.hadBefore()
	w.sendRules(before.rules)
	w.sendMemory(before.memory)
	w.sendServers(before.servers)
	w.sendPage(before.page)
}

func (w *work) sendMemory(before []known) {
	w.in.Memory, w.in.Forgotten = nil, nil
	for _, m := range w.reminded {
		if !slices.Contains(before, m) {
			w.in.Memory = append(w.in.Memory, m)
		}
	}
	for _, m := range before {
		if !slices.ContainsFunc(w.reminded, func(k known) bool { return k.ID == m.ID }) {
			w.in.Forgotten = append(w.in.Forgotten, m.ID)
		}
	}
}

func (w *work) sendServers(before []offered) {
	if w.in.Servers = w.offers; slices.Equal(before, w.offers) {
		w.in.Servers = nil
	}
}

// sendPage puts the text of the page in the message, or only how it differs from what the
// model has. When much of it is new, all of it goes along.
func (w *work) sendPage(before *string) {
	if !w.onPage() || len(w.Text) > wholeScopeBytes {
		return
	}
	page := &part{Text: &w.Text}
	if before != nil {
		if *before == w.Text {
			page = &part{Unchanged: true}
		} else if changes := merge.Lines(*before, w.Text); differs(changes) < len(w.Text)/2 {
			if text, ok := merge.Patch(*before, changes); ok && text == w.Text {
				page = &part{Changes: changes}
			}
		}
	}
	if !w.in.Selection {
		w.in.Editable = page
	} else if w.in.Whole != nil {
		w.in.Whole = page
	}
}

func differs(changes []merge.LineChange) (size int) {
	for _, c := range changes {
		size += len(c.Old) + len(c.New) + len(`{"line":100,"old":"","new":""},`)
	}
	return size
}

// leftPage is the text of the page after the changes of this run, when the model knows it
// without being told: it had all of the page, and wrote all that is new. Otherwise the next
// message says what is different.
func (w *work) leftPage() *string {
	if !w.onPage() || len(w.Text) > wholeScopeBytes {
		return nil
	}
	for _, m := range w.toolHistory {
		for _, call := range m.ToolCalls {
			t, ok := w.tool(call.Function.Name)
			// Others can change the page in their own way, such as the links in it.
			known := slices.Contains([]string{"patch_note", "write_note", rememberTool.Name}, t.Name)
			if ok && t.Changes && !known || strings.HasPrefix(call.Function.Arguments, `{"cleared":`) {
				return nil
			}
		}
	}
	doc, err := w.staged.Read(w.DocumentID)
	if err != nil || doc.Text == w.Text {
		return nil
	}
	return &doc.Text
}
