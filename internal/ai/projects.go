package ai

import (
	"slices"
	"strings"

	"folio/internal/offset"
	"folio/internal/templates"
	"folio/internal/vault"
)

const (
	// The model reads the rest of a longer project note when it needs it.
	projectBytes = 8 << 10
	// All together. Each message has them.
	projectsBytes = 24 << 10
)

// project is a note that says what the work in a folder is about.
type project struct {
	Path string `json:"path"`
	Text string `json:"text,omitempty"`
	// More tells that the note goes on, or that there was no room for any of it.
	More bool `json:"more,omitzero"`
}

// showProjects adds the project notes of all folders around what the run is about, the
// widest first. A chat of its own is about the files that the owner sent along.
func (w *work) showProjects() error {
	var about []string
	switch {
	case w.target != nil:
		about = []string{w.target.path}
	case w.onPage():
		about = []string{w.in.Document}
	default:
		about = []string{""}
		for _, f := range w.in.Files {
			if !f.LinkOnly {
				about = append(about, f.Path)
			}
		}
	}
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
		w.in.Projects = append(w.in.Projects, one)
	}
	slices.Reverse(w.in.Projects)
	for _, one := range w.in.Projects {
		if one.Text != "" { // So the owner can see what an answer goes by.
			w.tell(Activity{Kind: ActivityKindRead, Text: "Read", Path: one.Path})
		}
	}
	return nil
}
