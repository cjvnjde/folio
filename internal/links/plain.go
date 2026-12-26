package links

import (
	"path"
	"strings"

	"github.com/yuin/goldmark/v2/ast"
)

// Plain is a text as it reads, on one line: without its marks, its code blocks and the
// targets of its links.
func Plain(text string) string {
	src := []byte(text)
	var b strings.Builder
	ast.Walk(markdown.Parse(src), func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		switch n := n.(type) {
		case ast.BlockNode:
			b.WriteByte(' ')
		case *ast.Text:
			if entering {
				b.WriteString(decoded(n.Value.Str(src)))
				if n.SoftLineBreak() || n.HardLineBreak() {
					b.WriteByte(' ')
				}
			}
		case *tagNode:
			if entering {
				b.WriteString("#" + n.name)
			}
		case *wikiLink:
			if entering {
				b.WriteString(strings.TrimSuffix(path.Base(text[n.path.start:n.path.end]), ".md"))
			}
		case *ast.CodeSpan:
			if entering {
				b.WriteString(n.Value.Str(src))
			}
		}
		return ast.WalkContinue, nil
	})
	return strings.Join(strings.Fields(b.String()), " ")
}
