package links

import (
	"bytes"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"folio/internal/offset"
	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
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

// tags lists every tag of a note once, in the order of the text.
func (d document) tags() []Tag {
	var out []Tag
	add := func(name string, from int, at int) {
		form := Form(name)
		if !slices.ContainsFunc(out, func(t Tag) bool { return strings.EqualFold(Form(t.Name), form) }) {
			out = append(out, Tag{strings.Clone(name), from, tagLine(d.text, at)})
		}
	}
	if names := propertyTags(d.text[:d.body]); len(names) > 0 {
		at := len(d.text) - len(strings.TrimLeft(d.text[d.body:], " \t\r\n"))
		// Keep the indentation of the first line.
		at = max(d.body, strings.LastIndexAny(d.text[:at], "\r\n")+1)
		from := offset.UTF16(d.text[:at])
		for _, name := range names {
			add(name, from, at)
		}
	}
	if d.root == nil {
		return out
	}
	comments := commentsOf(d.root)
	labels, at, from := 0, 0, 0
	ast.Walk(d.root, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		switch n.(type) {
		case *ast.Link, *ast.Image:
			// The whole label opens the link.
			if entering {
				labels++
			} else {
				labels--
			}
		}
		if !entering || comments.hide(n) || labels > 0 {
			return ast.WalkContinue, nil
		}
		if tag, ok := n.(*tagNode); ok {
			next := d.body + tag.at
			// Footnotes can come before earlier text.
			if next < at {
				at, from = 0, 0
			}
			from += offset.UTF16(d.text[at:next])
			at = next
			add(tag.name, from, at)
		}
		return ast.WalkContinue, nil
	})
	return out
}

// Tags mostly end a line, so show more of what comes before one, from a whole word.
func tagLine(text string, at int) string {
	line := text[strings.LastIndexAny(text[:at], "\r\n")+1 : at]
	if before := []rune(line); len(before) > 100 {
		tail := string(before[len(before)-100:])
		if _, rest, ok := strings.Cut(tail, " "); ok {
			line = "…" + rest
		} else {
			line = "…" + tail
		}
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

// HasTag tells whether a tag is the given one or nested below it.
func HasTag(name, group string) bool {
	name, group = Fold(name), Fold(group)
	return name == group || strings.HasPrefix(name, group+"/")
}
