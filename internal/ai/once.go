package ai

import (
	"encoding/json/v2"
	"maps"
	"slices"
	"strings"

	"folio/internal/merge"
	"folio/internal/tools"
	"folio/internal/vault"
)

// A chat has each thing once: the page, the memory, the MCP servers and what the owner
// wrote for this place. A later message has only what changed since, and the names of other
// files that did. So the provider reads the rest from its cache, and the chat doesn't fill
// with copies.

// had is what the model has from the messages before.
type had struct {
	rules
	folder  folderState
	skills  []offeredSkill
	pages   map[string]*string // the texts of pages as the model knows them, by their links
	on      input              // the last message with a page
	memory  []known
	servers []offered
	files   map[string]string // the hashes of the notes and files that it knows, by path
}

// knowsPage sets what the model has of the page of the last message. The owner can come back
// to a page that an earlier one was about.
func (h *had) knowsPage(text *string) {
	if h.pages == nil {
		h.pages = map[string]*string{}
	}
	h.pages[h.on.Page] = text
	if delete(h.files, h.on.Document); text != nil {
		h.knows(h.on.Document, shortHash(hashOf(*text)))
	}
}

func (h *had) knows(path, hash string) {
	if h.files == nil {
		h.files = map[string]string{}
	}
	h.files[path] = hash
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
			h.knowsPage(t.left)
		}
	}
	h.read(w.attempt.messages)
	return h
}

func (h *had) read(messages []message) {
	calls := map[string]string{}
	for _, m := range messages {
		for _, call := range m.ToolCalls {
			calls[call.ID] = call.Function.Name
		}
		if m.Role == "tool" && slices.Contains(withHash, calls[m.ToolCallID]) {
			var out struct {
				Hash  string `json:"hash"`
				Path  string `json:"path"`
				Entry struct {
					Path string `json:"path"`
				} `json:"entry"`
			}
			if text, _ := m.Content.(string); json.Unmarshal([]byte(text), &out) == nil && out.Path+out.Entry.Path != "" {
				h.knows(out.Path+out.Entry.Path, out.Hash)
			}
		}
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
		if in.AboutFolder != "" || len(in.FolderEntries) > 0 || in.FolderMore > 0 || in.AboutFolderEntries != "" {
			h.folder = folderState{known: true, entries: in.FolderEntries, more: in.FolderMore}
		}
		if len(in.Skills) > 0 || in.AboutSkills != "" {
			h.skills = in.Skills
		}
		for _, sk := range in.ActiveSkills {
			if sk.Hash != "" {
				h.knows(sk.Path, sk.Hash)
			}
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
		for _, path := range in.Changed {
			delete(h.files, path)
		}
		for _, f := range in.Files {
			if f.Hash != "" {
				h.knows(f.Path, f.Hash)
			}
		}
		for _, p := range in.Parts {
			if p.Hash != "" {
				h.knows(p.Path, p.Hash)
			}
		}
		if in.Document != "" {
			h.on = in
		}
		page := in.Whole
		if page == nil && !in.Selection {
			page = in.Editable
		}
		switch {
		case page == nil:
		case page.Text != nil:
			raw := *page.Text
			if page.Anchored {
				if stripped, ok := tools.StripAnchored(raw); ok {
					raw = stripped
				}
			}
			h.knowsPage(&raw)
		case len(page.Changes) > 0 && h.pages[in.Page] != nil:
			if text, ok := merge.Patch(*h.pages[in.Page], page.Changes); ok {
				h.knowsPage(&text)
			} else {
				h.knowsPage(nil)
			}
		}
	}
}

// The tools whose results have the hash of a file: those that show the model its content,
// or change it only as the model says.
var withHash = []string{"read", "read_asset", "use_skill", "create_note", "patch_note", "write_note"}

// shortHash is enough of one to see that a file is not the same any more.
func shortHash(hash string) string { return hash[:min(len(hash), 8)] }

// hash is that of a file as the tools show it.
func (s *staged) hash(id string) string {
	if d := s.drafts[id]; d != nil {
		return shortHash(hashOf(d.Text))
	}
	s.mu.RLock()
	h := s.entries[id].Hash
	s.mu.RUnlock()
	return shortHash(h)
}

// hashAt returns the short hash of a live file at path, safe under concurrent reads.
func (s *staged) hashAt(filePath string) (string, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for id, e := range s.entries {
		if e.Path == filePath && !e.Deleted {
			if d := s.drafts[id]; d != nil {
				return shortHash(hashOf(d.Text)), true
			}
			return shortHash(e.Hash), true
		}
	}
	return "", false
}

// addHash puts the hash of a file in the result of a tool. So a later message can tell
// whether what the model has is still right.
func (w *work) addHash(tool string, out tools.Fields) {
	if !slices.Contains(withHash, tool) || out == nil {
		return
	}
	path, _ := out["path"].(string)
	if entry, ok := out["entry"].(tools.Fields); ok {
		path, _ = entry["path"].(string)
	}
	if h, ok := w.staged.hashAt(path); ok {
		out["hash"] = h
	}
}

// sendOnce leaves out what the model has already from an earlier message, and says what
// changed.
func (w *work) sendOnce() {
	before := w.hadBefore()
	w.sendRules(before.rules)
	w.sendSkills(before.skills)
	w.sendFolder(before.folder)
	w.sendMemory(before.memory)
	w.sendServers(before.servers)
	w.sendPage(before.pages[w.in.Page])
	w.sendChanged(before.files)
}

// sendChanged names the files that differ from what the model has. It hears that once, and
// again only after it read them. The content is not sent: often it doesn't matter any more.
func (w *work) sendChanged(before map[string]string) {
	if w.found == nil {
		// Without what the run changes itself, when it is called again.
		w.found = map[string]string{}
		w.staged.mu.RLock()
		for id, e := range w.entries {
			if !e.Deleted && e.Kind != vault.KindFolder {
				if d := w.drafts[id]; d != nil {
					w.found[e.Path] = shortHash(hashOf(d.Text))
				} else {
					w.found[e.Path] = shortHash(e.Hash)
				}
			}
		}
		w.staged.mu.RUnlock()
	}
	there := slices.Collect(maps.Values(w.found))
	w.in.Changed = nil
	for path, hash := range before {
		now, ok := w.found[path]
		same := now == hash && hash != "" // An older chat has none.
		if !ok && hash != "" {
			same = slices.Contains(there, hash) // It has another name.
		}
		if !same && !(path == w.in.Document && w.sendsPage()) {
			w.in.Changed = append(w.in.Changed, path)
		}
	}
	slices.Sort(w.in.Changed)
}

// sendsPage tells whether the text of the page goes along. A longer one has to be read.
func (w *work) sendsPage() bool { return w.onPage() && len(w.Text) <= wholeScopeBytes }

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
	if !w.sendsPage() {
		return
	}
	page := anchoredPart(w.Text, 0, len(w.Text))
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
	if (w.in.Editable == nil || !w.in.Editable.Anchored) && (w.in.Whole == nil || !w.in.Whole.Anchored) {
		w.in.AboutAnchors = ""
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
	if !w.sendsPage() || w.dropped[w.noteID()] {
		return nil
	}
	for _, m := range w.toolHistory {
		for _, call := range m.ToolCalls {
			t, ok := w.tool(call.Function.Name)
			// Others can change the page in their own way, such as the links in it. The size
			// of a block and a collapsed section are not in the text.
			known := slices.Contains([]string{"patch_note", "write_note", "fold_sections", "resize_block", "set_spelling", controlApp.Name, rememberTool.Name}, t.Name)
			if ok && t.Changes && !known || strings.HasPrefix(call.Function.Arguments, `{"cleared":`) {
				return nil
			}
		}
	}
	doc, err := w.staged.Read(w.noteID())
	if err != nil || doc.Text == w.Text {
		return nil
	}
	return &doc.Text
}
