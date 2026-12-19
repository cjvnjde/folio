package links

import (
	"bytes"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v3"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// A use and its editable path need not be adjacent: several reference links
// can share a single destination, even in another part of the document.
type site struct {
	at int
	span
	label    string
	property bool
}

type span struct {
	start, end  int
	wiki, angle bool
}

var markdown = newParser()

func newParser() parser.Parser {
	links := parser.NewLinkParser()
	p := parser.NewParser(
		parser.WithBlockParsers(parser.DefaultBlockParsers()...),
		parser.WithParagraphTransformers(parser.DefaultParagraphTransformers()...),
		parser.WithInlineParsers(
			util.Prioritized(parser.NewCodeSpanParser(), 100),
			util.Prioritized(wikiParser{}, 150),
			util.Prioritized(linkParser{links, links.(parser.CloseBlocker)}, 200),
			util.Prioritized(parser.NewAutoLinkParser(), 300),
			util.Prioritized(parser.NewRawHTMLParser(), 400),
			util.Prioritized(parser.NewEmphasisParser(), 500),
		),
	)
	return goldmark.New(goldmark.WithParser(p), goldmark.WithExtensions(extension.Footnote)).Parser()
}

// Goldmark exposes the link's opening bracket and the raw destination, but
// not the offset of the destination. Capture the closing bracket as it is
// parsed, rather than searching captions, code spans or titles for "](".
type linkParser struct {
	parser.InlineParser
	parser.CloseBlocker
}

func (p linkParser) Parse(parent ast.Node, r text.Reader, ctx parser.Context) ast.Node {
	line, pos := r.Position()
	n := p.InlineParser.Parse(parent, r, ctx)
	if n == nil || !bytes.HasPrefix(r.Source()[pos.Start:], []byte("](")) {
		return n
	}
	var dest []byte
	switch v := n.(type) {
	case *ast.Link:
		if v.Reference == nil {
			dest = v.Destination
		}
	case *ast.Image:
		if v.Reference == nil {
			dest = v.Destination
		}
	}
	if len(dest) > 0 {
		last, end := r.Position()
		r.SetPosition(line, pos)
		r.Advance(2)
		n.SetAttributeString("path", destination(r, dest))
		r.SetPosition(last, end)
	}
	return n
}

func destination(r text.Reader, dest []byte) span {
	r.SkipSpaces()
	_, pos := r.Position()
	angle := r.Peek() == '<'
	start := pos.Start
	if angle {
		start++
	}
	if !bytes.HasPrefix(r.Source()[start:], dest) {
		return span{}
	}
	return pathSpan(start, dest, false, angle)
}

func pathSpan(start int, raw []byte, wiki, angle bool) span {
	if wiki {
		raw, _, _ = bytes.Cut(raw, []byte("|"))
		// In Markdown tables, the alias separator is escaped.
		raw = bytes.TrimSuffix(raw, []byte(`\`))
		left := bytes.TrimLeft(raw, " \t")
		start += len(raw) - len(left)
		raw = left
	}
	if i := bytes.IndexAny(raw, "?#"); i >= 0 {
		raw = raw[:i]
	}
	if wiki {
		raw = bytes.TrimRight(raw, " \t")
	}
	return span{start, start + len(raw), wiki, angle}
}

type wikiParser struct{}
type wikiLink struct {
	*ast.Link
	path span
}
type commentMark struct{ *ast.String }

func (wikiParser) Trigger() []byte { return []byte{'!', '[', '%'} }

func (wikiParser) Parse(_ ast.Node, r text.Reader, _ parser.Context) ast.Node {
	line, pos := r.PeekLine()
	if bytes.HasPrefix(line, []byte("%%")) {
		r.Advance(2)
		return &commentMark{ast.NewString(line[:2])}
	}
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
	return &wikiLink{ast.NewLink(), pathSpan(pos.Start+start, line[start:start+end], true, false)}
}

func frontmatter(s string) int {
	line, rest, ok := strings.Cut(s, "\n")
	if !ok || strings.TrimSpace(strings.TrimPrefix(line, "\uFEFF")) != "---" {
		return 0
	}
	for rest != "" {
		line, rest, _ = strings.Cut(rest, "\n")
		switch strings.TrimRight(line, " \r\t") {
		case "---", "...":
			return len(s) - len(rest)
		}
	}
	return 0
}

type tag struct {
	name string
	at   int
}

// Inline HTML arrives as separate tags around Markdown nodes. Drop links
// only inside matched elements, not everything after a stray opening tag.
func inlineHTML(raw string, tags []tag, out []site) ([]tag, []site) {
	if len(raw) < 3 || strings.HasSuffix(raw, "/>") || raw[1] == '!' || raw[1] == '?' {
		return tags, out
	}
	name := strings.TrimPrefix(raw[1:], "/")
	i := strings.IndexAny(name, " \r\n\t>")
	if i <= 0 {
		return tags, out
	}
	name = strings.ToLower(name[:i])
	if raw[1] != '/' {
		return append(tags, tag{name, len(out)}), out
	}
	for i := len(tags) - 1; i >= 0; i-- {
		if tags[i].name == name {
			return tags[:i], out[:tags[i].at]
		}
	}
	return tags, out
}

func sites(input string) []site {
	if !strings.Contains(input, "[") {
		return nil
	}
	base := frontmatter(input)
	src := util.StringToReadOnlyBytes(input[base:])
	doc := markdown.Parse(text.NewReader(src))
	var out []site
	var defs map[string]span
	var comment bool
	var tags []tag
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		if _, ok := n.(*commentMark); ok {
			comment = !comment
		}
		if comment {
			return ast.WalkContinue, nil
		}
		var ref *ast.ReferenceLink
		s := site{at: n.Pos() + base}
		switch v := n.(type) {
		case *wikiLink:
			s.span = v.path
		case *ast.Link:
			ref = v.Reference
		case *ast.Image:
			ref = v.Reference
		case *ast.LinkReferenceDefinition:
			key := util.ToLinkReference(v.Label)
			if defs == nil {
				defs = make(map[string]span)
			}
			if _, exists := defs[key]; !exists {
				r := text.NewBlockReader(src, v.Lines())
				r.Advance(1)
				r.FindClosure('[', ']', text.FindClosureOptions{Advance: true, Newline: true})
				r.Advance(1) // ':'
				defs[key] = destination(r, v.Destination)
			}
			return ast.WalkSkipChildren, nil
		case *ast.RawHTML:
			raw := util.BytesToReadOnlyString(v.Segments.Value(src))
			tags, out = inlineHTML(raw, tags, out)
			return ast.WalkSkipChildren, nil
		default:
			return ast.WalkContinue, nil
		}
		if ref != nil {
			s.label = util.ToLinkReference(ref.Value)
		} else if a, ok := n.AttributeString("path"); ok {
			s.span = a.(span)
		}
		out = append(out, s)
		return ast.WalkContinue, nil
	})
	for i := range out {
		s := &out[i]
		if s.label != "" {
			s.span = defs[s.label]
		}
		if s.start > 0 {
			s.start += base
			s.end += base
		}
	}
	if base > 0 {
		out = append(out, propertySites(input[:base])...)
	}
	return out
}

// Obsidian links are quoted property values, including list items. Walk
// the syntax tree to avoid keys, comments, block literals and YAML aliases.
// Only rewrite a literal single-line value with an exact source match.
func propertySites(header string) []site {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(header), &doc); err != nil {
		return nil
	}
	starts := []int{0}
	for i, c := range header {
		if c == '\n' {
			starts = append(starts, i+1)
		}
	}
	var result []site
	var walk func(*yaml.Node)
	walk = func(n *yaml.Node) {
		for i, child := range n.Content {
			if n.Kind != yaml.MappingNode || i%2 == 1 {
				walk(child)
			}
		}
		if n.Kind != yaml.ScalarNode || n.Style&(yaml.SingleQuotedStyle|yaml.DoubleQuotedStyle) == 0 ||
			n.Line < 1 || n.Line > len(starts) || !strings.HasPrefix(strings.TrimPrefix(n.Value, "!"), "[") ||
			strings.ContainsAny(n.Value, "\n\r") {
			return
		}
		at := starts[n.Line-1]
		for i := 1; i < n.Column && at < len(header); i++ {
			_, size := utf8.DecodeRuneInString(header[at:])
			at += size
		}
		if at >= len(header) || (header[at] != '\'' && header[at] != '"') {
			return
		}
		at++
		if !strings.HasPrefix(header[at:], n.Value) {
			return
		}
		for _, s := range sites(n.Value) {
			if s.start <= 0 {
				continue
			}
			s.at += at
			s.start += at
			s.end += at
			s.property = true
			result = append(result, s)
		}
	}
	walk(&doc)
	return result
}
