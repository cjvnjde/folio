package templates

import (
	"slices"
	"strings"
	"time"

	"folio/internal/links"
	"go.yaml.in/yaml/v4"
)

const promptFolder = "Prompts"

// Prompt is a note in the Prompts folder at the root of the vault. Its text is
// what the owner says to an AI, so it counts as their own words once they choose
// it. web/src/vault/prompts.ts has the same rules for the chat in the app.
type Prompt struct {
	// Name is the path below the folder, without the extension.
	Name        string
	Description string
	// Blanks are what the owner has to say each time, in the order of the text.
	Blanks []string
	path   string
	text   string
}

// Prompts returns the saved prompts by path.
func Prompts(notes Notes) []Prompt {
	var out []Prompt
	for _, doc := range documents(notes, promptFolder) {
		out = append(out, prompt(doc.Path, doc.Text))
	}
	return out
}

// Description returns the trimmed value of the frontmatter property description,
// or empty when absent or not a scalar.
func Description(text string) string {
	text = strings.TrimPrefix(text, "\uFEFF")
	start := links.Frontmatter(text)
	return property(fields(text[:start]), "description")
}

func prompt(path, text string) Prompt {
	text = strings.TrimPrefix(text, "\uFEFF")
	start := links.Frontmatter(text)
	p := Prompt{
		Name:        strings.TrimSuffix(path[len(promptFolder)+1:], ".md"),
		Description: property(fields(text[:start]), "description"), path: path, text: text,
	}
	for _, match := range blank.FindAllStringSubmatch(text[start:], -1) {
		// There is no open note that could have a title.
		known := automatic.MatchString(match[0]) && !strings.EqualFold(match[1], "title")
		if !known && !slices.Contains(p.Blanks, match[1]) {
			p.Blanks = append(p.Blanks, match[1])
		}
	}
	return p
}

// Text is what the owner says with a prompt. A blank without a value stays, and
// links start at the root of the vault.
func (p Prompt) Text(notes Notes, values map[string]string, now time.Time) string {
	text := notes.Relocate(p.text, p.path, "Message.md")
	text = fillWords(text[links.Frontmatter(text):], "", now, nil)
	return strings.TrimSpace(blank.ReplaceAllStringFunc(text, func(match string) string {
		if value := strings.TrimSpace(values[blank.FindStringSubmatch(match)[1]]); value != "" {
			return value
		}
		return match
	}))
}

// property is the value of a field with one value.
func property(fields []*yaml.Node, name string) string {
	if n := value(fields, name); n != nil && n.Kind == yaml.ScalarNode && n.Tag != "!!null" {
		return strings.TrimSpace(n.Value)
	}
	return ""
}

func value(fields []*yaml.Node, name string) *yaml.Node {
	for i := 0; i+1 < len(fields); i += 2 {
		if fields[i].Value == name {
			return fields[i+1]
		}
	}
	return nil
}
