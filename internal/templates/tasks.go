package templates

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"path"
	"slices"
	"strings"

	"folio/internal/links"
	"go.yaml.in/yaml/v4"
)

// Task is a saved prompt that Folio runs by itself, because its note has a
// schedule. The note never says whether the task is turned on: files come from
// anywhere, and only the owner may turn one on, in the app.
type Task struct {
	Prompt
	// ID is that of the note.
	ID   string
	Path string
	// Schedule is as the owner wrote it. internal/schedule reads it.
	Schedule string
	// Writes is the page or folder that a run may change, from the root of the
	// vault. A page ends in .md.
	Writes string
	// Servers are the MCP servers that a run may use.
	Servers []string
}

// Tasks returns the scheduled prompts by path.
func Tasks(notes Notes) []Task {
	var out []Task
	for _, doc := range documents(notes, promptFolder) {
		if t, ok := TaskIn(doc.Path, doc.Text); ok {
			t.ID = doc.ID
			out = append(out, t)
		}
	}
	return out
}

// TaskIn reads a version of a note. It is a task if it is in the folder for
// prompts and has a schedule.
func TaskIn(name, text string) (Task, bool) {
	if !IsPrompt(name) {
		return Task{}, false
	}
	t := Task{Prompt: prompt(name, text), Path: name}
	// With the blanks, which have no place here: the owner has to hear of them.
	raw := t.text[:links.Frontmatter(t.text)]
	header := pairs(raw)
	if header == nil {
		header = fields(raw)
	}
	t.Schedule = property(header, "schedule")
	t.Writes = strings.Trim(property(header, "writes"), "/")
	t.Servers = servers(header)
	return t, t.Schedule != ""
}

// IsPrompt tells whether a note is a saved prompt.
func IsPrompt(name string) bool { return in(promptFolder, name) }

// HoldsPrompts tells whether a page or folder has to do with saved prompts.
func HoldsPrompts(name string) bool { return strings.EqualFold(name, promptFolder) || IsPrompt(name) }

// IsPage tells whether a run writes to one page, and not to a folder.
func (t Task) IsPage() bool { return strings.EqualFold(path.Ext(t.Writes), ".md") }

// servers is a list, or text with commas between the names.
func servers(fields []*yaml.Node) []string {
	n := value(fields, "servers")
	if n == nil {
		return nil
	}
	var names []string
	add := func(text string) {
		if name := strings.TrimPrefix(strings.TrimSpace(text), "@"); name != "" && !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	switch {
	case n.Kind == yaml.SequenceNode:
		for _, item := range n.Content {
			if item.Kind == yaml.ScalarNode && item.Tag != "!!null" {
				add(item.Value)
			}
		}
	case n.Kind == yaml.ScalarNode && n.Tag != "!!null":
		for name := range strings.SplitSeq(n.Value, ",") {
			add(name)
		}
	}
	return names
}

// Terms stand for all that the owner agrees to when they turn a task on: what
// the prompt says, when it runs, where it writes and which servers it uses. The
// name, the description and other properties are free to change.
func (t Task) Terms() string {
	names := slices.Clone(t.Servers)
	slices.Sort(names)
	raw, err := json.Marshal([]any{t.text[links.Frontmatter(t.text):], t.Schedule, t.Writes, names})
	if err != nil {
		return "" // text that is no UTF-8 is never in a note
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
