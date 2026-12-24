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
		text := strings.TrimPrefix(doc.Text, "\uFEFF")
		start := links.Frontmatter(text)
		p := Prompt{
			Name:        strings.TrimSuffix(doc.Path[len(promptFolder)+1:], ".md"),
			Description: description(text[:start]), path: doc.Path, text: text,
		}
		for _, match := range blank.FindAllStringSubmatch(text[start:], -1) {
			// There is no open note that could have a title.
			known := automatic.MatchString(match[0]) && !strings.EqualFold(match[1], "title")
			if !known && !slices.Contains(p.Blanks, match[1]) {
				p.Blanks = append(p.Blanks, match[1])
			}
		}
		out = append(out, p)
	}
	return out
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

func description(header string) string {
	pairs := fields(header)
	for i := 0; i+1 < len(pairs); i += 2 {
		if pairs[i].Value == "description" && pairs[i+1].Kind == yaml.ScalarNode && pairs[i+1].Tag != "!!null" {
			return strings.TrimSpace(pairs[i+1].Value)
		}
	}
	return ""
}
