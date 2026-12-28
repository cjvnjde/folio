package templates

import (
	"regexp"
	"strings"

	"folio/internal/links"
	"go.yaml.in/yaml/v4"
)

const instructions = "instructions"

var hasInstructions = regexp.MustCompile(`(?m)^(?:instructions|"instructions"|'instructions')[ \t]*:`)

// Instructions are what the property of this name in a note says to everyone who works on it, people
// and AI: a text, or a list of texts. Other values are none. It is not ok
// when the property is there, but nobody can read the YAML around it.
func Instructions(text string) (words string, ok bool) {
	text = strings.TrimPrefix(text, "\uFEFF")
	raw := text[:links.Frontmatter(text)]
	header := pairs(raw)
	if header == nil {
		if header = fields(raw); header == nil {
			return "", !hasInstructions.MatchString(raw)
		}
	}
	n := value(header, instructions)
	switch {
	case n == nil:
	case n.Kind == yaml.ScalarNode && n.Tag == "!!str":
		return strings.TrimSpace(n.Value), true
	case n.Kind == yaml.SequenceNode:
		var lines []string
		for _, item := range n.Content {
			if line := strings.TrimSpace(item.Value); item.Kind == yaml.ScalarNode && item.Tag == "!!str" && line != "" {
				lines = append(lines, "- "+line)
			}
		}
		return strings.Join(lines, "\n"), true
	}
	return "", true
}
