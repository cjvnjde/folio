package links

import (
	"bytes"
	"regexp"
	"slices"
	"strings"

	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/extension"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
	"github.com/yuin/goldmark/v2/util"
)

// A use and its editable path need not be adjacent: several reference links
// can share a single destination, even in another part of the document.
type site struct {
	at int
	span
	property bool
}

type span struct {
	start, end        int
	wiki, angle, html bool
	bare              bool // in an HTML tag without quotes
}

var markdown = parser.New(
	parser.WithBlockParsers(
		util.Prioritized[parser.BlockParser](mathBlock{}, 50),
		util.Prioritized[parser.BlockParser](frameBlock{}, 50),
	),
	parser.WithInlineParsers(
		util.Prioritized[parser.InlineParser](wikiParser{}, 150),
		util.Prioritized[parser.InlineParser](commentParser{}, 150),
		util.Prioritized[parser.InlineParser](tagParser{}, 160),
		util.Prioritized[parser.InlineParser](inlineLiteral{}, 170),
	),
	parser.WithExtensions(extension.NewFootnoteParser()),
)

// document is a note taken apart: its properties and its Markdown.
type document struct {
	text string
	body int      // where the Markdown starts, after the properties
	root ast.Node // its positions count from body; nil without a link or a tag
	code bool     // whether links inside <code> count too
}

func read(text string) document {
	d := document{text: text, body: Frontmatter(text)}
	if source := text[d.body:]; strings.Contains(source, "[") || tagUse.MatchString(source) || pathTag.MatchString(source) {
		d.root = markdown.Parse(d.source())
	}
	return d
}

func (d document) source() []byte { return util.StringToReadOnlyBytes(d.text[d.body:]) }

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
	raw = raw[:pathEnd(raw, wiki)]
	if wiki {
		raw = bytes.TrimRight(raw, " \t")
	}
	return span{start: start, end: start + len(raw), wiki: wiki, angle: angle}
}

var characterCode = regexp.MustCompile(`^&#(?:[0-9]{1,7}|[xX][0-9a-fA-F]{1,6});`)

// pathEnd is where the heading or the query of a link begins. The "#" of a
// character code such as &#233; is a part of the path.
func pathEnd(raw []byte, wiki bool) int {
	for i, c := range raw {
		if c == '?' || c == '#' && (wiki || i == 0 || !characterCode.Match(raw[i-1:])) {
			return i
		}
	}
	return len(raw)
}

type element struct {
	name string
	at   int
}

// Inline HTML arrives as separate tags around Markdown nodes. Drop links
// only inside a matched <code>, not everything after a stray opening tag.
func inlineCode(raw string, open []element, out []site) ([]element, []site) {
	if len(raw) < 3 || strings.HasSuffix(raw, "/>") || raw[1] == '!' || raw[1] == '?' {
		return open, out
	}
	name := strings.TrimPrefix(raw[1:], "/")
	i := strings.IndexAny(name, " \r\n\t>")
	if i <= 0 {
		return open, out
	}
	name = strings.ToLower(name[:i])
	if name != "code" {
		return open, out
	}
	if raw[1] != '/' {
		return append(open, element{name, len(out)}), out
	}
	for i := len(open) - 1; i >= 0; i-- {
		if open[i].name == name {
			return open[:i], out[:open[i].at]
		}
	}
	return open, out
}

// sites lists the links of a note: those in the text first, then those in the
// properties.
func (d document) sites() []site {
	var out []site
	if d.root != nil {
		out = d.textSites()
	}
	if d.body > 0 && strings.Contains(d.text[:d.body], "[") {
		out = append(out, propertySites(d.text[:d.body])...)
	}
	return out
}

func (d document) textSites() []site {
	src := d.source()
	comments := commentsOf(d.root)
	var out, tags []site
	var hidden map[int]bool
	var open []element
	ast.Walk(d.root, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		if comments.hide(n) {
			// Goldmark resolves references before this walk. A visible link
			// must never rewrite a definition inside a %% comment.
			if def, ok := n.(*ast.LinkReferenceDefinition); ok {
				if hidden == nil {
					hidden = make(map[int]bool)
				}
				hidden[d.body+def.Destination.Index().Start] = true
			}
			return ast.WalkContinue, nil
		}
		s := site{at: n.Pos() + d.body}
		switch v := n.(type) {
		case *wikiLink:
			s.span = v.path
		case *ast.Link:
			s.span = destination(src, v.Destination)
		case *ast.Image:
			s.span = destination(src, v.Destination)
		case *ast.RawHTML:
			if !d.code {
				open, out = inlineCode(v.Value.Str(src), open, out)
			}
			tags = append(tags, tagSites(src, v.Value.Indices())...)
			return ast.WalkSkipChildren, nil
		case *ast.HTMLBlock:
			var lines []text.Index
			for _, line := range v.Value.Segments() {
				lines = append(lines, text.NewIndexFromSegment(line))
			}
			tags = append(tags, tagSites(src, lines)...)
			return ast.WalkSkipChildren, nil
		default:
			return ast.WalkContinue, nil
		}
		if s.start > 0 {
			s.start += d.body
			s.end += d.body
		}
		out = append(out, s)
		return ast.WalkContinue, nil
	})
	if len(hidden) != 0 {
		out = slices.DeleteFunc(out, func(s site) bool { return hidden[s.start] })
	}
	for _, s := range tags {
		s.at += d.body
		s.start += d.body
		s.end += d.body
		out = append(out, s)
	}
	return out
}
