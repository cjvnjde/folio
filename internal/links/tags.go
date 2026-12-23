package links

import (
	"bytes"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
	"go.yaml.in/yaml/v4"
)

// Tag is the first use of a tag in a note. One from the properties points at
// the note's first line of text.
type Tag struct {
	Name    string
	From    int // UTF-16 offset
	Excerpt string
}

// The same rules as web/src/markdown/tags.ts: letters, digits, emoji, "_" and "-", with
// "/" between nested names, and more than a number.
const tagWord = `[\p{L}\p{M}\p{N}\p{So}\x{1F3FB}-\x{1F3FF}\x{200D}_-]+`

var (
	tagName  = regexp.MustCompile(`^` + tagWord + `(?:/` + tagWord + `)*`)
	tagText  = regexp.MustCompile(`[\p{L}\p{N}\p{So}]`)
	tagOther = regexp.MustCompile(`[^\p{N}/]`)
	tagUse   = regexp.MustCompile(`#` + tagWord)
	tagKey   = regexp.MustCompile(`(?m)^tags[ \t]*:`)
)

func validTag(name string) bool { return tagText.MatchString(name) && tagOther.MatchString(name) }

type tagParser struct{}
type tagNode struct {
	*ast.Text
	name string
	at   int
}

func (tagParser) Trigger() []byte { return []byte{'#'} }

func (tagParser) Parse(_ ast.Node, r text.Reader, _ parser.Context) ast.Node {
	before := r.PrecedingCharacter()
	line, pos := r.PeekLine()
	if !unicode.IsSpace(before) && !strings.ContainsRune("(){}\"'“‘«„*_~|>", before) &&
		!bytes.HasSuffix(r.Source()[:pos.Start], []byte("==")) {
		return nil
	}
	name := string(tagName.Find(line[1:]))
	if !validTag(name) {
		return nil
	}
	end := pos.Start + 1 + len(name)
	r.Advance(1 + len(name))
	return &tagNode{ast.NewText(text.NewSingleLineValue(text.NewIndex(pos.Start, end), nil)), name, pos.Start}
}

// Tags lists every tag of a note once, in the order of the text.
func Tags(input string) []Tag {
	base := frontmatter(input)
	var out []Tag
	add := func(name string, from int, at int) {
		if !slices.ContainsFunc(out, func(t Tag) bool { return strings.EqualFold(t.Name, name) }) {
			out = append(out, Tag{strings.Clone(name), from, tagLine(input, at)})
		}
	}
	if names := propertyTags(input[:base]); len(names) > 0 {
		at := base + len(input[base:]) - len(strings.TrimLeft(input[base:], " \t\r\n"))
		// Keep the indentation of the first line.
		at = max(base, strings.LastIndexAny(input[:at], "\r\n")+1)
		from := units(input[:at])
		for _, name := range names {
			add(name, from, at)
		}
	}
	if !tagUse.MatchString(input[base:]) {
		return out
	}
	doc := markdown.Parse([]byte(input[base:]))
	var comment bool
	marks := commentMarks(doc)
	at, offset := 0, 0
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch v := n.(type) {
		case *commentMark:
			if comment || marks > 1 {
				comment = !comment
			}
			marks--
		case *ast.Link, *ast.Image:
			// The whole label opens the link.
			return ast.WalkSkipChildren, nil
		case *tagNode:
			if comment {
				break
			}
			// Footnotes can come before earlier text.
			if v.at+base < at {
				at, offset = 0, 0
			}
			offset += units(input[at : v.at+base])
			at = v.at + base
			add(v.name, offset, at)
		}
		return ast.WalkContinue, nil
	})
	return out
}

// Tags mostly end a line, so show more of what comes before one, from a whole word.
func tagLine(text string, at int) string {
	line := text[strings.LastIndexAny(text[:at], "\r\n")+1 : at]
	if before := []rune(line); len(before) > 100 {
		_, rest, _ := strings.Cut(string(before[len(before)-100:]), " ")
		line = "…" + rest
	}
	after := text[at:]
	if end := strings.IndexAny(after, "\r\n"); end >= 0 {
		after = after[:end]
	}
	if rest := []rune(after); len(rest) > 100 {
		after = string(rest[:100])
	}
	return strings.TrimSpace(line + after)
}

func units(s string) int {
	if len(s) == utf8.RuneCountInString(s) {
		return len(s)
	}
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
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

// HasTag tells whether a tag is the given one or nested below it.
func HasTag(name, group string) bool {
	name, group = strings.ToLower(name), strings.ToLower(group)
	return name == group || strings.HasPrefix(name, group+"/")
}
