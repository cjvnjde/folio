package links

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"go.yaml.in/yaml/v4"
)

// The longest header, as in web/src/markdown/properties.ts.
const headerLimit = 64 << 10

var (
	headerStart = regexp.MustCompile(`^\x{FEFF}?---[ \t]*\r?\n`)
	headerEnd   = regexp.MustCompile(`(?m)^(?:---|\.\.\.)[ \t]*\r?$`)
	// Only a key or a comment after the opening line makes it a YAML header.
	// Otherwise the note starts with a rule.
	yamlStart = regexp.MustCompile(`^[ \t]*(?:#|(?:[\w.-]+|".+?"|'.+?')[ \t]*:)`)
	tagKey    = regexp.MustCompile(`(?m)^tags[ \t]*:`)
)

// Frontmatter returns the length of a note's YAML header, with its closing line
// but without the line break after it. It is 0 for a note without properties.
func Frontmatter(text string) int {
	start := len(headerStart.FindString(text))
	if start == 0 || !yamlStart.MatchString(text[start:]) {
		return 0
	}
	end := headerEnd.FindStringIndex(text[start:])
	if end == nil || end[0] > headerLimit {
		return 0
	}
	return start + len(strings.TrimSuffix(text[start:start+end[1]], "\r"))
}

// Obsidian links are quoted property values, including list items. Walk
// the syntax tree to avoid keys, comments, block literals and YAML aliases.
// Only rewrite a literal single-line value with an exact source match.
func propertySites(header string) []site {
	var doc yaml.Node
	// A closing Markdown fence ("---") begins a second document in YAML.
	if err := yaml.Load([]byte(header), &doc, yaml.WithSingleDocument()); err != nil {
		return nil
	}
	starts := []int{0}
	for i, c := range header {
		if c == '\n' {
			starts = append(starts, i+1)
		}
	}
	var result []site
	var walk func(*yaml.Node)
	walk = func(n *yaml.Node) {
		for i, child := range n.Content {
			if n.Kind != yaml.MappingNode || i%2 == 1 {
				walk(child)
			}
		}
		if n.Kind != yaml.ScalarNode || n.Style&(yaml.SingleQuotedStyle|yaml.DoubleQuotedStyle) == 0 ||
			n.Line < 1 || n.Line > len(starts) || !strings.HasPrefix(strings.TrimPrefix(n.Value, "!"), "[") ||
			strings.ContainsAny(n.Value, "\n\r") {
			return
		}
		at := starts[n.Line-1]
		for i := 1; i < n.Column && at < len(header); i++ {
			_, size := utf8.DecodeRuneInString(header[at:])
			at += size
		}
		if at >= len(header) || (header[at] != '\'' && header[at] != '"') {
			return
		}
		at++
		if !strings.HasPrefix(header[at:], n.Value) {
			return
		}
		for _, s := range read(n.Value).sites() {
			if s.start <= 0 {
				continue
			}
			s.at += at
			s.start += at
			s.end += at
			s.property = true
			result = append(result, s)
		}
	}
	walk(&doc)
	return result
}

// The tags property is a list, or text with commas or spaces between the names.
func propertyTags(header string) []string {
	if !tagKey.MatchString(header) {
		return nil
	}
	var doc struct {
		Tags any `yaml:"tags"`
	}
	if err := yaml.Load([]byte(header), &doc, yaml.WithSingleDocument()); err != nil {
		return nil
	}
	var names []string
	add := func(value string) {
		name := strings.TrimPrefix(strings.TrimSpace(value), "#")
		if tagName.FindString(name) == name && validTag(name) {
			names = append(names, name)
		}
	}
	switch v := doc.Tags.(type) {
	case string:
		for _, name := range strings.FieldsFunc(v, func(r rune) bool { return r == ',' || unicode.IsSpace(r) }) {
			add(name)
		}
	case []any:
		for _, item := range v {
			if name, ok := item.(string); ok {
				add(name)
			}
		}
	}
	return names
}
