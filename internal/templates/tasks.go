package templates

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"path"
	"slices"
	"strings"
	"time"

	"folio/internal/links"
	"go.yaml.in/yaml/v4"
)

const automationFolder = "Automations"

// Task is an automation in the Automations folder at the root of the vault that
// Folio runs by itself, because its note has a schedule. The note never says
// whether the automation is turned on: files come from anywhere, and only the
// owner may turn one on, in the app.
type Task struct {
	// Name is the path below Automations without the extension.
	Name        string
	Description string
	// Blanks are {{blank}} placeholders in the body, which an unattended run can't fill.
	Blanks []string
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

	text string
}

// Tasks returns the scheduled automations by path.
func Tasks(notes Notes) []Task {
	var out []Task
	for _, doc := range documents(notes, automationFolder) {
		if t, ok := TaskIn(doc.Path, doc.Text); ok {
			t.ID = doc.ID
			out = append(out, t)
		}
	}
	return out
}

// TaskIn reads a version of a note. It is a task if it is in the Automations
// folder and has a schedule.
func TaskIn(name, text string) (Task, bool) {
	if !IsAutomation(name) {
		return Task{}, false
	}
	text, header, blanks := instruction(text)
	t := Task{
		Name:        nameBelow(automationFolder, name),
		Description: property(header, "description"),
		Path:        name,
		Schedule:    property(header, "schedule"),
		Writes:      strings.Trim(property(header, "writes"), "/"),
		Servers:     servers(header),
		Blanks:      blanks,
		text:        text,
	}
	return t, t.Schedule != ""
}

// instruction reads a note that the assistant follows, a skill or an automation: its text without
// a byte order mark, its properties, and the blanks that Folio can't fill by itself.
func instruction(note string) (text string, header []*yaml.Node, blanks []string) {
	text = strings.TrimPrefix(note, "\uFEFF")
	start := links.Frontmatter(text)
	raw := text[:start]
	if header = pairs(raw); header == nil {
		header = fields(raw)
	}
	for _, match := range blank.FindAllStringSubmatch(text[start:], -1) {
		known := automatic.MatchString(match[0]) && !strings.EqualFold(match[1], "title")
		if !known && !slices.Contains(blanks, match[1]) {
			blanks = append(blanks, match[1])
		}
	}
	return text, header, blanks
}

// IsAutomation tells whether a note is in the Automations folder.
func IsAutomation(name string) bool { return in(automationFolder, name) }

// HoldsAutomations tells whether a page or folder has to do with automations.
func HoldsAutomations(name string) bool {
	return strings.EqualFold(name, automationFolder) || IsAutomation(name)
}

// IsPage tells whether a run writes to one page, and not to a folder.
func (t Task) IsPage() bool { return strings.EqualFold(path.Ext(t.Writes), ".md") }

// Text is the automation instruction with relative links anchored at the vault root
// and {{date}}/{{time}} filled in.
func (t Task) Text(notes Notes, now time.Time) string {
	text := notes.Relocate(t.text, t.Path, "Message.md")
	return strings.TrimSpace(fillWords(text[links.Frontmatter(text):], "", now, nil))
}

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
