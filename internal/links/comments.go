package links

import (
	"bytes"

	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
)

// commentParser marks each %%. Text between two of them is a comment, also
// when it spans several paragraphs.
type commentParser struct{}

type commentMark struct{ *ast.Text }

func (commentParser) Trigger() []byte { return []byte{'%'} }

func (commentParser) Parse(_ ast.Node, r text.Reader, _ parser.Context) ast.Node {
	line, pos := r.PeekLine()
	if !bytes.HasPrefix(line, []byte("%%")) {
		return nil
	}
	r.Advance(2)
	return &commentMark{ast.NewText(text.NewSingleLineValue(text.NewIndex(pos.Start, pos.Start+2), nil))}
}

// comments tells which nodes of a document are inside a comment.
type comments struct {
	marks int // that are still to come
	open  bool
}

func commentsOf(doc ast.Node) *comments {
	c := &comments{}
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if _, ok := n.(*commentMark); ok && entering {
			c.marks++
		}
		return ast.WalkContinue, nil
	})
	return c
}

// hide takes every node of the document once, in order. The last mark of an odd
// number is text, as in "20%% more".
func (c *comments) hide(n ast.Node) bool {
	if _, ok := n.(*commentMark); ok {
		if c.open || c.marks > 1 {
			c.open = !c.open
		}
		c.marks--
	}
	return c.open
}
