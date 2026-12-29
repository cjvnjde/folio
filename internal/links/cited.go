package links

import (
	"regexp"
	"slices"
	"strings"

	"github.com/yuin/goldmark/v2/ast"
)

// Citation is a link that has words of its target in its title.
type Citation struct {
	Target, Quote string
	// Where the title is in the text, with its quotation marks and the space before
	// them. Without it, a plain link is left. Links with a number, such as [Nature][1],
	// have one title together.
	From, To int
}

// Citations are those of a text, in their order.
func Citations(text string) []Citation {
	if !strings.Contains(text, "](") && !strings.Contains(text, "]:") {
		return nil
	}
	src := []byte(text)
	var out []Citation
	ast.Walk(markdown.Parse(src), func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if link, ok := n.(*ast.Link); ok && entering {
			target, quote := decoded(link.Destination.Str(src)), decoded(link.Title.Str(src))
			if target != "" && strings.TrimSpace(quote) != "" {
				from, to := titleAt(src, link)
				out = append(out, Citation{target, quote, from, to})
			}
		}
		return ast.WalkContinue, nil
	})
	return out
}

func titleAt(src []byte, link *ast.Link) (from, to int) {
	parts := link.Title.Indices()
	if len(parts) == 0 {
		return 0, 0
	}
	from, to = parts[0].Start-1, parts[len(parts)-1].Stop+1
	for from > 0 && strings.IndexByte(" \t\r\n", src[from-1]) >= 0 {
		from--
	}
	return from, to
}

// decoded is a target or a title without the escapes of Markdown.
func decoded(raw string) string { return string(markdownDecoder.Decode([]byte(raw))) }

var escapedTitle = regexp.MustCompile(`\]\((?:<[^<>\n]*>|(?:[^\s()<]|\([^\s()]*\))+)[ \t]+(\\)"(?:[^"\\\n]|\\[^\n])*?(\\)"[ \t]*\)`)

// PlainTitles takes away the backslashes that a model can put before the quotation marks
// around the title of a link, as in JSON: [Site](https://a.example \"exact words\"). With
// them it is no link. Code stays as it is. The browser reads such links in the same way, see
// web/src/assistant/answerMarkdown.ts.
func PlainTitles(text string) string {
	found := escapedTitle.FindAllStringSubmatchIndex(text, -1)
	if len(found) == 0 {
		return text
	}
	var prose []span
	ast.Walk(markdown.Parse([]byte(text)), func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if t, ok := n.(*ast.Text); ok && entering && !t.Value.IsOwned() {
			at := t.Value.Index()
			prose = append(prose, span{start: at.Start, end: at.Stop})
		}
		return ast.WalkContinue, nil
	})
	for _, at := range slices.Backward(found) {
		if slices.ContainsFunc(prose, func(s span) bool { return s.start <= at[0] && at[0] < s.end }) {
			text = text[:at[2]] + text[at[3]:at[4]] + text[at[5]:]
		}
	}
	return text
}
