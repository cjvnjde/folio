package links

import (
	"bytes"

	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
)

// wikiParser parses [[Note]] and ![[picture.png]].
type wikiParser struct{}

type wikiLink struct {
	ast.Link
	path span
}

func (wikiParser) Trigger() []byte { return []byte{'!', '['} }

func (wikiParser) Parse(_ ast.Node, r text.Reader, _ parser.Context) ast.Node {
	line, pos := r.PeekLine()
	start := 2
	if line[0] == '!' {
		start++
	}
	if !bytes.HasPrefix(line[start-2:], []byte("[[")) {
		return nil
	}
	end := bytes.IndexAny(line[start:], "[]\n\r")
	if end <= 0 || !bytes.HasPrefix(line[start+end:], []byte("]]")) {
		return nil
	}
	r.Advance(start + end + 2)
	n := &wikiLink{path: pathSpan(pos.Start+start, line[start:start+end], true, false)}
	n.Init(n)
	return n
}
