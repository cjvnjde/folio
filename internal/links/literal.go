package links

import (
	"bytes"
	"regexp"
	"unicode"
	"unicode/utf8"

	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
)

// Formulas, blanks and embedded pages can hold what looks like a tag or a link,
// for example a color. The rules are the same as in
// web/src/markdown/grammar.ts.

// inlineLiteral parses $a$, $$a$$ and {{Where to?}}.
type inlineLiteral struct{}

var (
	inlineMath  = regexp.MustCompile(`^\$(?:\\[^\n]|[^$\\\n])+\$`)
	displayMath = regexp.MustCompile(`^\$\$[^$\n]+\$\$`)
	blank       = regexp.MustCompile(`^\{\{[ \t]*[^{}\s](?:[^{}\r\n]*[^{}\s])?[ \t]*\}\}`)
)

func (inlineLiteral) Trigger() []byte { return []byte{'$', '{'} }

func (inlineLiteral) Parse(parent ast.Node, r text.Reader, _ parser.Context) ast.Node {
	line, pos := r.PeekLine()
	n := literalLen(line)
	if n == 0 || inTable(parent, r.Source()) && crossesCell(line[:n]) {
		return nil
	}
	r.Advance(n)
	return ast.NewText(text.NewSingleLineValue(text.NewIndex(pos.Start, pos.Start+n), nil))
}

// This parser takes a table for a paragraph. A formula stays in its cell.
func inTable(parent ast.Node, src []byte) bool {
	p, ok := parent.(*ast.Paragraph)
	return ok && len(p.Source()) > 0 && src[p.Source()[0].Start] == '|'
}

func crossesCell(literal []byte) bool {
	for i, c := range literal {
		if c == '|' && literal[i-1] != '\\' {
			return true
		}
	}
	return false
}

func literalLen(line []byte) int {
	if line[0] == '{' {
		return len(blank.Find(line))
	}
	if bytes.HasPrefix(line, []byte("$$")) {
		return len(displayMath.Find(line))
	}
	// Prices such as $5 and $6 are not a formula.
	n := len(inlineMath.Find(line))
	if n == 0 {
		return 0
	}
	first, _ := utf8.DecodeRune(line[1:])
	last, _ := utf8.DecodeLastRune(line[:n-1])
	if unicode.IsSpace(first) || unicode.IsSpace(last) || n < len(line) && line[n] >= '0' && line[n] <= '9' {
		return 0
	}
	return n
}

// mathBlock parses the lines between two lines of $$, or up to the end.
type mathBlock struct{}

func isMathFence(line []byte) bool {
	return bytes.HasPrefix(line, []byte("$$")) && len(bytes.TrimSpace(line)) == 2
}

func (mathBlock) Trigger() []byte { return []byte{'$'} }

func (mathBlock) Open(parent ast.Node, r text.Reader, _ parser.Context) (ast.Node, parser.State) {
	line, _ := r.PeekLine()
	if parent.Kind() != ast.KindDocument || !isMathFence(line) {
		return nil, parser.NoChildren
	}
	r.AdvanceToEOL()
	return newLiteralBlock(), parser.NoChildren
}

func (mathBlock) Continue(_ ast.Node, r text.Reader, _ parser.Context) parser.State {
	line, _ := r.PeekLine()
	r.AdvanceToEOL()
	if isMathFence(line) {
		return parser.Close
	}
	return parser.Continue | parser.NoChildren
}

func (mathBlock) Close(ast.Node, text.Reader, parser.Context) {}
func (mathBlock) CanInterruptParagraph() bool                 { return true }
func (mathBlock) CanAcceptIndentedLine() bool                 { return false }

// frameBlock parses an <iframe>, also inside backticks. Its srcdoc can hold
// empty lines, which end other HTML in Markdown.
type frameBlock struct{}

// The longest frame, as htmlLimit in the browser.
const frameLimit = 2 << 20

var frames = [...]*regexp.Regexp{framePattern(""), framePattern("`"), framePattern("``")}

func framePattern(ticks string) *regexp.Regexp {
	open, end := "", ""
	if ticks != "" {
		open = ticks + `[ \t]*(?:\r?\n {0,3})?`
		end = `(?:\r?\n[ \t]*)?` + ticks + `[ \t]*`
	}
	const tag = `<iframe\s(?:"[^"]*"|'[^']*'|[^"'<>])*>\s*</iframe\s*>[ \t]*`
	return regexp.MustCompile(`(?i)^ {0,3}` + open + tag + end + `(?:\r?\n|$)`)
}

var frameEnd = parser.NewContextKey()

func (frameBlock) Trigger() []byte { return []byte{'<', '`'} }

func (frameBlock) Open(parent ast.Node, r text.Reader, pc parser.Context) (ast.Node, parser.State) {
	if parent.Kind() != ast.KindDocument {
		return nil, parser.NoChildren
	}
	_, pos := r.PeekLine()
	rest := r.Source()[pos.Start:]
	limited := rest[:min(len(rest), frameLimit)]
	for _, frame := range frames {
		n := len(frame.Find(limited))
		if n == 0 || n == frameLimit && n < len(rest) {
			continue
		}
		pc.Set(frameEnd, pos.Start+n)
		r.AdvanceToEOL()
		return newLiteralBlock(), parser.NoChildren
	}
	return nil, parser.NoChildren
}

func (frameBlock) Continue(_ ast.Node, r text.Reader, pc parser.Context) parser.State {
	if _, pos := r.PeekLine(); pos.Start >= pc.Get(frameEnd).(int) {
		return parser.Close
	}
	r.AdvanceToEOL()
	return parser.Continue | parser.NoChildren
}

func (frameBlock) Close(ast.Node, text.Reader, parser.Context) {}
func (frameBlock) CanInterruptParagraph() bool                 { return true }
func (frameBlock) CanAcceptIndentedLine() bool                 { return false }

// A code block is the node of Markdown whose text is taken as it is.
func newLiteralBlock() ast.Node {
	return ast.NewCodeBlock(ast.CodeBlockKindFenced, text.Lines{})
}
