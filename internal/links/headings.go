package links

import (
	"strconv"
	"strings"
	"unicode"

	"folio/internal/offset"
	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/text"
	"golang.org/x/text/cases"
	"golang.org/x/text/language"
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

// HeadingSlugs gives the headings of a note their anchors, as in [[Note#next-steps]].
// Call it for every heading in order: a repeated one gets a number.
// web/src/markdown/slugs.ts has the same rule.
func HeadingSlugs() func(title string) string {
	used := map[string]bool{}
	return func(title string) string {
		stem := HeadingSlug(title)
		slug := stem
		for i := 1; used[slug]; i++ {
			slug = stem + "-" + strconv.Itoa(i)
		}
		used[slug] = true
		return slug
	}
}

// HeadingSlug is the anchor of the first heading with a title.
func HeadingSlug(title string) string {
	var out strings.Builder
	space := false
	// As in the browser, a sigma at the end of a word has a form of its own.
	for _, r := range cases.Lower(language.Und).String(title) {
		switch {
		case unicode.IsSpace(r):
			space = true
			continue
		case r != '_' && r != '-' && !unicode.In(r, unicode.L, unicode.N, unicode.M):
			continue
		}
		if space {
			out.WriteByte('-')
			space = false
		}
		out.WriteRune(r)
	}
	if space {
		out.WriteByte('-')
	}
	return out.String()
}
