package links

import (
	"strings"

	"github.com/yuin/goldmark/v2/ast"
)

// Citation is a link that has words of its target in its title.
type Citation struct{ Target, Quote string }

// Citations are those of a text, in their order.
func Citations(text string) []Citation {
	if !strings.Contains(text, "](") {
		return nil
	}
	src := []byte(text)
	var out []Citation
	ast.Walk(markdown.Parse(src), func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if link, ok := n.(*ast.Link); ok && entering {
			target, quote := decoded(link.Destination.Str(src)), decoded(link.Title.Str(src))
			if target != "" && strings.TrimSpace(quote) != "" {
				out = append(out, Citation{target, quote})
			}
		}
		return ast.WalkContinue, nil
	})
	return out
}

// decoded is a target or a title without the escapes of Markdown.
func decoded(raw string) string { return string(markdownDecoder.Decode([]byte(raw))) }
