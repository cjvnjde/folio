package links

import (
	"strings"

	"folio/internal/offset"
	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/text"
)

// Heading is one line of a note's outline.
type Heading struct {
	Level int
	Text  string // as in the source, with its Markdown
	From  int    // UTF-16 offset of the text
}

// Headings lists the headings of a note in the order of the text. What looks
// like one in the properties or inside a comment is none.
func Headings(note string) []Heading {
	d := document{text: note, body: Frontmatter(note)}
	root := markdown.Parse(d.source())
	comments := commentsOf(root)
	var out []Heading
	at, from := 0, 0
	ast.Walk(root, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering || comments.hide(n) {
			return ast.WalkContinue, nil
		}
		if h, ok := n.(*ast.Heading); ok && len(h.Source()) > 0 {
			next := d.body + h.Source()[0].Start
			// Footnotes can come before earlier text.
			if next < at {
				at, from = 0, 0
			}
			from += offset.UTF16(note[at:next])
			at = next
			out = append(out, Heading{h.Level, strings.Clone(text.NewLines(h.Source()).Str(d.source())), from})
		}
		return ast.WalkContinue, nil
	})
	return out
}
