package links

import (
	"bytes"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"

	"folio/internal/offset"
	"github.com/yuin/goldmark/v2/ast"
)

// Section is a part of a note that can be collapsed: a heading with the text below it, or a
// collapsible block, which is <details> around Markdown. The browser finds them in the same
// way, see web/src/editor/folding/sections.ts. sections.cases.json beside it tests both.
type Section struct {
	// Key tells the section from the others of its note, without the text of its title. The
	// long code of a note has keys too, which only the browser knows.
	Key   string
	Title string // as in the source, with its Markdown
	Level int    // of the heading, or 0 for a block
	From  int    // UTF-16 offset of the title
	Open  bool   // whether it starts out open
}

// A space is what JavaScript takes for one.
const (
	space = `[\s\v\p{Z}\x{FEFF}]`
	wraps = `(?:b|strong|i|em|code|h[1-6])`
)

var (
	detailsStart = regexp.MustCompile(`(?i)^ {0,3}<details(` + space + `[^<>]*)?>[ \t]*$`)
	detailsLine  = regexp.MustCompile(`(?i)^` + space + `*<details`)
	detailsTitle = regexp.MustCompile(`(?i)^((?: {0,3}<details(` + space + `[^<>]*)?>)?[ \t]*<summary(?:` + space + `[^<>]*)?>(?:<` + wraps + `>)*)(.*?)(?:</` + wraps + `>)*</summary>[ \t]*$`)
	detailsEnd   = regexp.MustCompile(`(?i)^ {0,3}</details>[ \t]*$`)
	startsOpen   = regexp.MustCompile(`(?i)` + space + `open(?:` + space + `|=|$)`)
)

// The longest HTML that is looked at for the tags of a block.
const tagsLimit = 4096

// piece is something at the top level of a note, or one of the tags in it.
type piece struct {
	kind    pieceKind
	section Section // of a heading or an opening tag, with an offset in bytes
	block   int     // the HTML that a tag is in
	line    int     // of the title or of the closing tag
}

type pieceKind int

const (
	plainPiece pieceKind = iota
	headingPiece
	openPiece
	closePiece
)

// Sections lists what can be collapsed in a note, in the order of the text. A heading
// without anything below it is not there.
func Sections(note string) []Section {
	d := document{text: note, body: Frontmatter(note)}
	pieces := d.pieces()
	paired := pairs(pieces)

	var out []Section
	seen := map[string]int{}
	name := func(s *Section, text string) {
		s.Key = textHash(text)
		if n := seen[text]; n > 0 {
			s.Key += "." + strconv.Itoa(n)
		}
		seen[text]++
	}
	// The headings that text still goes to, by the block that they are in.
	type started struct{ level, at int }
	blocks := [][]started{nil}
	filled := map[int]bool{}
	for _, p := range pieces {
		last := len(blocks) - 1
		tag := (p.kind == openPiece || p.kind == closePiece) && paired[p.block]
		if p.kind == headingPiece {
			for n := len(blocks[last]); n > 0 && blocks[last][n-1].level >= p.section.Level; n-- {
				blocks[last] = blocks[last][:n-1]
			}
		}
		if !tag || p.kind == openPiece {
			for _, block := range blocks {
				for _, heading := range block {
					filled[heading.at] = true
				}
			}
		}
		switch {
		case p.kind == headingPiece:
			name(&p.section, strconv.Itoa(p.section.Level)+p.section.Key)
			blocks[last] = append(blocks[last], started{p.section.Level, len(out)})
			out = append(out, p.section)
		case p.kind == openPiece && tag:
			name(&p.section, "d"+p.section.Title)
			filled[len(out)] = true
			out = append(out, p.section)
			blocks = append(blocks, nil)
		case p.kind == closePiece && tag:
			blocks = blocks[:last]
		}
	}
	at, from := 0, 0
	for i := range out {
		from += offset.UTF16(note[at:out[i].From])
		at, out[i].From = out[i].From, from
	}
	i := -1
	return slices.DeleteFunc(out, func(Section) bool { i++; return !filled[i] })
}

// pieces takes the top level of a note apart. Until a heading has its key, the key is its
// Markdown.
func (d document) pieces() []piece {
	src := d.source()
	root := markdown.Parse(src)
	var out []piece
	lines, counted := 0, 0
	lineAt := func(at int) int {
		if at < counted {
			lines, counted = 0, 0
		}
		lines += bytes.Count(src[counted:at], []byte("\n"))
		counted = at
		return lines
	}
	for n := root.FirstChild(); n != nil; n = n.NextSibling() {
		switch v := n.(type) {
		case *ast.Heading:
			if p, ok := d.heading(v); ok {
				out = append(out, p)
				continue
			}
		case *ast.HTMLBlock:
			if segments := v.Value.Segments(); len(segments) > 0 {
				from := segments[0].Start
				if tags := tagsIn(string(src[from:segments[len(segments)-1].Stop])); tags != nil {
					first := lineAt(from)
					for _, p := range tags {
						p.block, p.line = from, p.line+first
						p.section.From += d.body + from
						out = append(out, p)
					}
					continue
				}
			}
		}
		out = append(out, piece{})
	}
	return out
}

// heading is a line of the outline. A bare "#" is text while somebody writes it.
func (d document) heading(h *ast.Heading) (piece, bool) {
	src := d.text[d.body:]
	at := h.Pos()
	if len(h.Source()) > 0 {
		at = h.Source()[0].Start
	}
	if at < 0 {
		return piece{}, false
	}
	endOf := func(at int) int {
		if n := strings.IndexByte(src[at:], '\n'); n >= 0 {
			return at + n
		}
		return len(src)
	}
	from, to := strings.LastIndexByte(src[:at], '\n')+1, endOf(at)
	if h.HeadingKind == ast.HeadingKindSetext {
		// The line below the last one of the text.
		to = endOf(min(len(src), endOf(h.Source()[len(h.Source())-1].Start)+1))
	}
	source := strings.TrimLeft(src[from:to], " ")
	source = strings.ReplaceAll(strings.TrimSuffix(source, "\r"), "\r\n", "\n")
	if strings.Trim(source, "#") == "" {
		return piece{}, false
	}
	title := ""
	for i, line := range h.Source() {
		if i > 0 {
			title += "\n"
		}
		title += strings.TrimSpace(src[line.Start:line.Stop])
	}
	return piece{kind: headingPiece, section: Section{
		Key: source, Title: title, Level: h.Level, From: d.body + at, Open: true,
	}}, true
}

// tagsIn are the tags in HTML that holds nothing else, with their places in it.
func tagsIn(html string) []piece {
	html = strings.TrimRight(html, "\r\n")
	if len(utf16.Encode([]rune(html))) >= tagsLimit {
		return nil
	}
	var out []piece
	lines := strings.Split(html, "\n")
	at := 0
	for n := 0; n < len(lines); n++ {
		line := strings.TrimSuffix(lines[n], "\r")
		if detailsEnd.MatchString(line) {
			out = append(out, piece{kind: closePiece, line: n})
			at += len(lines[n]) + 1
			continue
		}
		alone := detailsStart.FindStringSubmatch(line)
		if alone != nil {
			if n == len(lines)-1 {
				return nil
			}
			at += len(lines[n]) + 1
			n++
			line = strings.TrimSuffix(lines[n], "\r")
		}
		match := detailsTitle.FindStringSubmatch(line)
		if match == nil || (alone != nil) == detailsLine.MatchString(line) {
			return nil
		}
		attributes := match[2]
		if alone != nil {
			attributes = alone[1]
		}
		out = append(out, piece{kind: openPiece, line: n, section: Section{
			Title: match[3], From: at + len(match[1]), Open: startsOpen.MatchString(attributes),
		}})
		at += len(lines[n]) + 1
	}
	return out
}

// pairs tells in which HTML all tags have a partner. The others stay HTML, and so do their
// partners elsewhere.
func pairs(pieces []piece) map[int]bool {
	paired := map[int]bool{}
	for _, p := range pieces {
		if p.kind == openPiece || p.kind == closePiece {
			paired[p.block] = true
		}
	}
	for again := true; again; {
		again = false
		var open []int
		closed := map[int]bool{}
		for i, p := range pieces {
			switch {
			case !paired[p.block]:
			case p.kind == openPiece:
				open = append(open, i)
			case p.kind == closePiece:
				last := -1
				if n := len(open) - 1; n >= 0 {
					last, open = open[n], open[:n]
				}
				if last >= 0 && p.line > pieces[last].line+1 {
					closed[last] = true
				} else {
					paired[p.block], again = false, true
				}
			}
		}
		for i, p := range pieces {
			if p.kind == openPiece && !closed[i] && paired[p.block] {
				paired[p.block], again = false, true
			}
		}
	}
	return paired
}

// textHash is hash of web/src/lib/text.ts.
func textHash(text string) string {
	value := uint32(0x811c9dc5)
	for _, unit := range utf16.Encode([]rune(text)) {
		value = (value ^ uint32(unit)) * 0x01000193
	}
	return strconv.FormatUint(uint64(value), 36)
}
