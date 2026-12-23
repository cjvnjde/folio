package links

import (
	"bytes"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/extension"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
	"github.com/yuin/goldmark/v2/util"
	"go.yaml.in/yaml/v4"
)

// A use and its editable path need not be adjacent: several reference links
// can share a single destination, even in another part of the document.
type site struct {
	at int
	span
	property bool
}

type span struct {
	start, end  int
	wiki, angle bool
}

var markdown = parser.New(
	parser.WithBlockParsers(
		util.Prioritized[parser.BlockParser](mathBlock{}, 50),
		util.Prioritized[parser.BlockParser](frameBlock{}, 50),
	),
	parser.WithInlineParsers(
		util.Prioritized[parser.InlineParser](wikiParser{}, 150),
		util.Prioritized[parser.InlineParser](tagParser{}, 160),
		util.Prioritized[parser.InlineParser](inlineLiteral{}, 170),
	),
	parser.WithExtensions(extension.NewFootnoteParser()),
)

// Goldmark retains the original destination span even for reference links.
// Multiple uses can share one destination elsewhere in the document.
func destination(src []byte, dest text.SingleLineValue) span {
	if dest.IsOwned() || dest.IsEmpty() {
		return span{}
	}
	start := dest.Index().Start
	return pathSpan(start, dest.Bytes(src), false, start > 0 && src[start-1] == '<')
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
	ast.Link
	path span
}
type commentMark struct{ *ast.Text }

func (wikiParser) Trigger() []byte { return []byte{'!', '[', '%'} }

func (wikiParser) Parse(_ ast.Node, r text.Reader, _ parser.Context) ast.Node {
	line, pos := r.PeekLine()
	if bytes.HasPrefix(line, []byte("%%")) {
		r.Advance(2)
		return &commentMark{ast.NewText(text.NewSingleLineValue(text.NewIndex(pos.Start, pos.Start+2), nil))}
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
	n := &wikiLink{path: pathSpan(pos.Start+start, line[start:start+end], true, false)}
	n.Init(n)
	return n
}

var yamlStart = regexp.MustCompile(`^[ \t]*(?:#|(?:[\w.-]+|".+?"|'.+?')[ \t]*:)`)

func frontmatter(s string) int {
	line, rest, ok := strings.Cut(s, "\n")
	if !ok || strings.TrimSpace(strings.TrimPrefix(line, "\uFEFF")) != "---" || !yamlStart.MatchString(rest) {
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
	doc := markdown.Parse(src)
	marks := commentMarks(doc)
	var out []site
	var hidden map[int]bool
	var comment bool
	var tags []tag
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		if _, ok := n.(*commentMark); ok && (comment || marks > 1) {
			comment = !comment
		}
		if _, ok := n.(*commentMark); ok {
			marks--
		}
		if comment {
			// Goldmark resolves references before this walk. A visible link
			// must never rewrite a definition inside a %% comment.
			if def, ok := n.(*ast.LinkReferenceDefinition); ok {
				if hidden == nil {
					hidden = make(map[int]bool)
				}
				hidden[base+def.Destination.Index().Start] = true
			}
			return ast.WalkContinue, nil
		}
		s := site{at: n.Pos() + base}
		switch v := n.(type) {
		case *wikiLink:
			s.span = v.path
		case *ast.Link:
			s.span = destination(src, v.Destination)
		case *ast.Image:
			s.span = destination(src, v.Destination)
		case *ast.RawHTML:
			raw := v.Value.Str(src)
			tags, out = inlineHTML(raw, tags, out)
			return ast.WalkSkipChildren, nil
		default:
			return ast.WalkContinue, nil
		}
		if s.start > 0 {
			s.start += base
			s.end += base
		}
		out = append(out, s)
		return ast.WalkContinue, nil
	})
	if len(hidden) != 0 {
		out = slices.DeleteFunc(out, func(s site) bool { return hidden[s.start] })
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
	// A closing Markdown fence ("---") begins a second document in YAML.
	if err := yaml.Load([]byte(header), &doc, yaml.WithSingleDocument()); err != nil {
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

// commentMarks counts the %% marks. The last one of an odd number is text.
func commentMarks(doc ast.Node) (count int) {
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if _, ok := n.(*commentMark); ok && entering {
			count++
		}
		return ast.WalkContinue, nil
	})
	return count
}
