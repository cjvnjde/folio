package ai

import (
	"encoding/json/v2"
	"slices"
	"strings"

	"folio/internal/offset"
	"folio/internal/templates"
	"folio/internal/vault"
)

const (
	// The model reads the rest of a longer project note, or of longer instructions in a
	// note, when it needs it.
	projectBytes = 8 << 10
	// All project notes together.
	projectsBytes = 24 << 10
)

// project is a note that says what the work in a folder is about.
type project struct {
	Path string `json:"path"`
	Text string `json:"text,omitempty"`
	// More tells that the note goes on, or that there was no room for any of it.
	More bool `json:"more,omitzero"`
}

// noteWords are the instructions in the property instructions of the note that a run is about.
type noteWords struct {
	Text string `json:"text,omitempty"`
	More bool   `json:"more,omitzero"`
}

// rules are what the owner wrote for the place where a run works. The model follows them,
// unlike everything else that it gets from the vault.
type rules struct {
	projects []project
	note     noteWords
}

func (r rules) tokens() int {
	size := len(r.note.Text)
	for _, one := range r.projects {
		size += len(one.Text)
	}
	return size / tokenBytes
}

// sentRules are the rules that go along with a message.
type sentRules struct {
	Projects         []project  `json:"projects,omitempty"`
	AboutProjects    string     `json:"aboutProjects,omitempty"`
	NoteInstructions *noteWords `json:"noteInstructions,omitempty"`
	AboutNote        string     `json:"aboutNoteInstructions,omitempty"`
}

func (in sentRules) rules() rules {
	r := rules{projects: in.Projects}
	if in.NoteInstructions != nil {
		r.note = *in.NoteInstructions
	}
	return r
}

// showRules adds the project notes of all folders around what the run is about, and the
// instructions in its note. A chat of its own is about the files that the owner sent along.
func (w *work) showRules() error {
	switch {
	case w.target != nil:
		if w.target.page {
			w.showNoteWords(w.target.path, w.scope)
		}
		return w.showProjects(w.target.path)
	case w.onPage():
		// The text is that of the editor, and all of it, also when only a part goes along.
		w.showNoteWords(w.in.Document, w.Text)
		return w.showProjects(w.in.Document)
	}
	return w.showProjects(w.sentAlong()...)
}

// sentAlong is what a chat of its own is about. The root is always part of it.
func (w *work) sentAlong() []string {
	about := []string{""}
	for _, f := range w.in.Files {
		if !f.LinkOnly {
			about = append(about, f.Path)
		}
	}
	return about
}

func (w *work) showNoteWords(name, text string) {
	words, ok := templates.Instructions(text)
	if !ok {
		w.in.Omissions = append(w.in.Omissions, "The instructions in the property instructions of this note were left out, because its properties are not valid YAML.")
	}
	if words == "" {
		return
	}
	w.rules.note.Text = offset.Left(words, projectBytes)
	w.rules.note.More = len(w.rules.note.Text) < len(words)
	w.in.NoteInstructions = &w.rules.note
	w.tell(Activity{Kind: ActivityKindRead, Text: "Read the instructions in", Path: name})
}

// showProjects adds the project notes around these files and folders, the widest first.
func (w *work) showProjects(about ...string) error {
	tree, _ := w.staged.Tree()
	var notes []vault.Entry
	for _, name := range about {
		for _, e := range templates.Projects(tree, name) {
			if !slices.Contains(notes, e) && w.readable(e.ID) == nil {
				notes = append(notes, e)
			}
		}
	}
	left := projectsBytes
	var found []project
	// The closest ones matter most.
	for _, e := range slices.Backward(notes) {
		doc, err := w.staged.Read(e.ID)
		if err != nil {
			return errVault
		}
		text := strings.TrimSpace(doc.Text)
		if text == "" {
			continue
		}
		one := project{Path: e.Path, Text: offset.Left(text, min(projectBytes, left))}
		one.More = len(one.Text) < len(text)
		left -= len(one.Text)
		found = append(found, one)
	}
	slices.Reverse(found)
	w.rules.projects, w.in.Projects = found, found
	for _, one := range found {
		if one.Text != "" { // So the owner can see what an answer goes by.
			w.tell(Activity{Kind: ActivityKindRead, Text: "Read", Path: one.Path})
		}
	}
	return nil
}

// keepProjects lets a chat of its own keep the projects of the files that came with earlier
// messages. It is still about them when the next message names no file.
func (w *work) keepProjects() error {
	if w.onPage() {
		return nil
	}
	about := []string{""}
	for _, one := range w.rulesBefore().projects {
		about = append(about, one.Path)
	}
	return w.showProjects(append(about, w.sentAlong()...)...)
}

// What stands beside rules that take the place of others. The policy says it too, but in
// the instructions alone a model can overlook it.
const (
	newProjects   = "They replace all projects of earlier messages."
	noProjects    = "The projects of earlier messages don't count any more. There are none now."
	newNoteWords  = "They replace the noteInstructions of earlier messages."
	noneInTheNote = "The noteInstructions of earlier messages don't count any more. The note has none now."
)

// sendOnce leaves out the rules that the model has already from an earlier message, and
// says so when they changed. So a chat has each version once, and the provider reads it
// from its cache.
func (w *work) sendOnce() {
	before, now := w.rulesBefore(), w.rules
	w.in.sentRules = sentRules{}
	if !slices.Equal(before.projects, now.projects) {
		w.in.Projects = now.projects
		switch {
		case len(now.projects) == 0:
			w.in.AboutProjects = noProjects
		case len(before.projects) > 0:
			w.in.AboutProjects = newProjects
		}
	}
	if before.note != now.note {
		switch {
		case now.note == noteWords{}:
			w.in.AboutNote = noneInTheNote
		case before.note != noteWords{}:
			w.in.AboutNote = newNoteWords
			fallthrough
		default:
			w.in.NoteInstructions = &now.note
		}
	}
}

// rulesBefore are those that count for the model after the messages before this one. They
// come from the messages themselves: so they are right for each version of a chat, after a
// summary, and for a chat that goes on from its transcripts.
func (w *work) rulesBefore() (r rules) {
	hasProjects, hasNote := false, false
	look := func(messages []message) bool {
		for _, m := range slices.Backward(messages) {
			var in sentRules
			if m.Role != "user" || json.Unmarshal([]byte(m.text()), &in) != nil {
				continue
			}
			has := in.rules()
			if !hasProjects && (len(in.Projects) > 0 || in.AboutProjects != "") {
				r.projects, hasProjects = has.projects, true
			}
			if !hasNote && (in.NoteInstructions != nil || in.AboutNote != "") {
				r.note, hasNote = has.note, true
			}
			if hasProjects && hasNote {
				return true
			}
		}
		return false
	}
	if look(w.attempt.messages) {
		return r
	}
	for _, t := range slices.Backward(w.earlier) {
		if t.summary != "" || look(t.transcript) {
			break
		}
	}
	return r
}
