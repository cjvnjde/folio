package links

import (
	"bytes"
	"path"
	"regexp"
	"strings"

	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/extension"
	east "github.com/yuin/goldmark/v2/extension/ast"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
	"github.com/yuin/goldmark/v2/util"
	"go.yaml.in/yaml/v4"
)

// Block is a rendered Markdown block that can have a chosen size.
// From and To are byte offsets in BrowserLines(text) (where all line breaks are "\n").
type Block struct {
	Kind       string
	From, To   int
	Source     string
	Target     string
	Columns    int
	Rows       int
	ViewLayout string
	HasShape   bool
}

// BrowserSpan converts text to browser line breaks ("\n") and maps a byte span [from, to] into it.
func BrowserSpan(raw string, from, to int) (string, int, int) {
	if !strings.Contains(raw, "\r") {
		return raw, from, to
	}
	var out strings.Builder
	out.Grow(len(raw))
	mappedFrom, mappedTo := -1, -1
	for i := 0; i < len(raw); i++ {
		if i == from {
			mappedFrom = out.Len()
		}
		if i == to {
			mappedTo = out.Len()
		}
		if raw[i] == '\r' {
			out.WriteByte('\n')
			if i+1 < len(raw) && raw[i+1] == '\n' {
				i++
				if i == from {
					mappedFrom = out.Len()
				}
				if i == to {
					mappedTo = out.Len()
				}
			}
			continue
		}
		out.WriteByte(raw[i])
	}
	if mappedFrom < 0 {
		mappedFrom = out.Len()
	}
	if mappedTo < 0 {
		mappedTo = out.Len()
	}
	return out.String(), mappedFrom, mappedTo
}

// trackedBlock is a custom AST block for $$...$$ math blocks and <iframe> srcdoc blocks
// that preserves its exact byte span in the source.
type trackedBlock struct {
	ast.BaseBlock
	kind     string
	from, to int
}

var trackedBlockKind = ast.NewNodeKind("TrackedBlock")

func (n *trackedBlock) Kind() ast.NodeKind        { return trackedBlockKind }
func (n *trackedBlock) Dump([]byte) *ast.NodeDump { return nil }

type trackedMath struct{}

func (trackedMath) Trigger() []byte { return []byte{'$'} }
func (trackedMath) Open(parent ast.Node, r text.Reader, _ parser.Context) (ast.Node, parser.State) {
	line, pos := r.PeekLine()
	if parent.Kind() != ast.KindDocument || !isMathFence(line) {
		return nil, parser.NoChildren
	}
	r.AdvanceToEOL()
	return &trackedBlock{kind: "math", from: pos.Start, to: trimEOL(r.Source(), pos.Stop)}, parser.NoChildren
}
func (trackedMath) Continue(node ast.Node, r text.Reader, _ parser.Context) parser.State {
	line, pos := r.PeekLine()
	r.AdvanceToEOL()
	node.(*trackedBlock).to = trimEOL(r.Source(), pos.Stop)
	if isMathFence(line) {
		return parser.Close
	}
	return parser.Continue | parser.NoChildren
}
func (trackedMath) Close(ast.Node, text.Reader, parser.Context) {}
func (trackedMath) CanInterruptParagraph() bool                 { return true }
func (trackedMath) CanAcceptIndentedLine() bool                 { return false }

type trackedFrame struct{}

func (trackedFrame) Trigger() []byte { return []byte{'<', '`'} }
func (trackedFrame) Open(parent ast.Node, r text.Reader, pc parser.Context) (ast.Node, parser.State) {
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
		end := pos.Start + n
		pc.Set(frameEnd, end)
		r.AdvanceToEOL()
		return &trackedBlock{kind: "srcdoc", from: pos.Start, to: trimEOL(r.Source(), end)}, parser.NoChildren
	}
	return nil, parser.NoChildren
}
func (trackedFrame) Continue(_ ast.Node, r text.Reader, pc parser.Context) parser.State {
	if _, pos := r.PeekLine(); pos.Start >= pc.Get(frameEnd).(int) {
		return parser.Close
	}
	r.AdvanceToEOL()
	return parser.Continue | parser.NoChildren
}
func (trackedFrame) Close(ast.Node, text.Reader, parser.Context) {}
func (trackedFrame) CanInterruptParagraph() bool                 { return true }
func (trackedFrame) CanAcceptIndentedLine() bool                 { return false }

var blockParser = parser.New(
	parser.WithBlockParsers(
		util.Prioritized[parser.BlockParser](trackedMath{}, 50),
		util.Prioritized[parser.BlockParser](trackedFrame{}, 50),
	),
	parser.WithInlineParsers(
		util.Prioritized[parser.InlineParser](wikiParser{}, 150),
		util.Prioritized[parser.InlineParser](commentParser{}, 150),
		util.Prioritized[parser.InlineParser](inlineLiteral{}, 170),
	),
	parser.WithExtensions(
		extension.NewTableParser(),
		extension.NewFootnoteParser(),
	),
)

var (
	htmlEmbedInfo    = regexp.MustCompile(`(?i)^html-embed(?:[ \t]+table=(?:previous|[1-9]\d{0,5}))?$`)
	imgTagOnly       = regexp.MustCompile(`(?is)^\s*<img\b[^>]*>\s*$`)
	detailsTag       = regexp.MustCompile(`(?i)^</?(?:details|summary)(?:\s|>|$)`)
	unfinishedFrm    = regexp.MustCompile(`(?i)^<iframe\b`)
	listOrQuote      = regexp.MustCompile(`^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)*$`)
	pictureExt       = regexp.MustCompile(`(?i)\.(?:png|jpe?g|gif|webp|svg|avif|mp4|m4v|webm|ogv|mov)$`)
	nonResizable     = regexp.MustCompile(`(?i)\.(?:mp3|m4a|aac|wav|oga|ogg|flac|opus|docx|xlsx|pptx|epub|ipynb|zip)$`)
	inlineImgTag     = regexp.MustCompile(`(?i)<img\b[^>]*>`)
	blockHTMLTag     = regexp.MustCompile(`(?i)<(address|article|aside|audio|blockquote|canvas|caption|center|col|colgroup|dd|dialog|div|dl|dt|embed|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|iframe|img|li|main|menu|nav|object|ol|p|picture|pre|section|svg|table|tbody|td|tfoot|th|thead|tr|ul|video)(?:\s[^>]*)?>`)
	validViewLayouts = map[string]bool{"table": true, "list": true, "board": true, "cards": true, "calendar": true}
)

// IsPicture reports whether an embed target is an image, video, or HTTP(S) URL.
func IsPicture(target string) bool {
	if strings.HasPrefix(strings.ToLower(target), "http://") || strings.HasPrefix(strings.ToLower(target), "https://") {
		return true
	}
	return pictureExt.MatchString(linkedFile(target))
}

// IsResizableEmbed reports whether an embed target has resize handles in Folio.
func IsResizableEmbed(target string) bool {
	file := linkedFile(target)
	return !nonResizable.MatchString(file)
}

func linkedFile(target string) string {
	target = strings.TrimSpace(target)
	if i := strings.IndexAny(target, "#?"); i >= 0 {
		target = target[:i]
	}
	return target
}

func trimEOL(src []byte, end int) int {
	for end > 0 && (src[end-1] == '\n' || src[end-1] == '\r') {
		end--
	}
	return end
}

// BlockAt finds the rendered Markdown block containing [from, to] in text (raw bytes).
// The returned Block has byte offsets in BrowserLines(text) (with "\n" line breaks).
func BlockAt(raw string, from, to int) (Block, bool) {
	norm, start, end := BrowserSpan(raw, from, to)
	if start < 0 || end < start || end > len(norm) {
		return Block{}, false
	}
	body := Frontmatter(norm)
	if start < body {
		return Block{}, false
	}
	src := util.StringToReadOnlyBytes(norm[body:])
	root := blockParser.Parse(src)
	relStart, relEnd := start-body, end-body

	var found *Block
	var opaque [][2]int // code blocks, html blocks, tracked blocks, code spans, comments
	comments := commentsOf(root)
	commentStart := -1

	_ = ast.Walk(root, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		wasHidden := comments.open
		hidden := comments.hide(n)
		if cm, ok := n.(*commentMark); ok {
			idx := cm.Value.Index()
			if !wasHidden && hidden {
				commentStart = idx.Start
			} else if wasHidden && !hidden && commentStart >= 0 {
				opaque = append(opaque, [2]int{body + commentStart, body + idx.Stop})
				commentStart = -1
			}
			return ast.WalkContinue, nil
		}
		if hidden {
			return ast.WalkContinue, nil
		}
		switch node := n.(type) {
		case *trackedBlock:
			opaque = append(opaque, [2]int{body + node.from, body + node.to})
			if node.from <= relStart && relEnd <= node.to {
				source := norm[body+node.from : body+node.to]
				if node.kind == "math" {
					source = mathBody(source)
				}
				found = &Block{Kind: node.kind, From: body + node.from, To: body + node.to, Source: source}
			}
			return ast.WalkSkipChildren, nil

		case *east.Table:
			a, b := tableSpan(node, src)
			if a < b {
				opaque = append(opaque, [2]int{body + a, body + b})
				if a <= relStart && relEnd <= b {
					cols, rows := tableShape(node)
					if cols > 0 {
						found = &Block{
							Kind:    "table",
							From:    body + a,
							To:      body + b,
							Source:  norm[body+a : body+b],
							Columns: cols,
							Rows:    rows,
						}
					}
				}
			}
			return ast.WalkSkipChildren, nil

		case *ast.CodeBlock:
			a, b := codeBlockSpan(node, src)
			if a < b {
				opaque = append(opaque, [2]int{body + a, body + b})
				if node.CodeBlockKind == ast.CodeBlockKindFenced && a <= relStart && relEnd <= b {
					if blk, ok := fencedBlock(norm, body+a, body+b, node, src); ok {
						found = &blk
					}
				}
			}
			return ast.WalkSkipChildren, nil

		case *ast.HTMLBlock:
			a, b := nodeSpan(node, src)
			if a < b {
				opaque = append(opaque, [2]int{body + a, body + b})
				if a <= relStart && relEnd <= b {
					rawHTML := norm[body+a : body+b]
					trimmed := strings.TrimSpace(rawHTML)
					if !detailsTag.MatchString(trimmed) && !unfinishedFrm.MatchString(trimmed) {
						found = &Block{
							Kind:     "html",
							From:     body + a,
							To:       body + b,
							Source:   rawHTML,
							HasShape: imgTagOnly.MatchString(rawHTML),
						}
					}
				}
			}
			return ast.WalkSkipChildren, nil

		case *ast.CodeSpan:
			if pos := node.Pos(); pos >= 0 {
				rawLen := len(node.Value.Bytes(src))
				opaque = append(opaque, [2]int{body + pos, body + pos + rawLen})
			}
			return ast.WalkSkipChildren, nil
		}
		return ast.WalkContinue, nil
	})

	if found != nil {
		return *found, true
	}
	for _, span := range opaque {
		if span[0] <= start && end <= span[1] {
			return Block{}, false
		}
	}

	// Inline blocks on a line: gallery, embed, display math $$...$$, or inline block HTML (e.g. <img>).
	lineStart := strings.LastIndexByte(norm[:start], '\n') + 1
	lineEnd := len(norm)
	if nl := strings.IndexByte(norm[end:], '\n'); nl >= 0 {
		lineEnd = end + nl
	}

	// Check gallery first (2+ pictures on one line with nothing else except list/quote markers).
	if blk, ok := galleryOnLine(norm, lineStart, lineEnd, start, end); ok {
		return blk, true
	}

	// Check single embed.
	blocks := NewBlocks(norm)
	for _, e := range blocks.Embeds {
		if e.From <= start && end <= e.To {
			target := embedTarget(norm[e.From:e.To])
			if !IsResizableEmbed(target) {
				return Block{}, false
			}
			return Block{
				Kind:     "embed",
				From:     e.From,
				To:       e.To,
				Source:   norm[e.From:e.To],
				Target:   target,
				HasShape: IsPicture(target),
			}, true
		}
	}

	// Check single-line display math $$...$$.
	line := norm[lineStart:lineEnd]
	for i := 0; i < len(line); {
		at := strings.Index(line[i:], "$$")
		if at < 0 {
			break
		}
		pos := i + at
		n := len(displayMath.FindString(line[pos:]))
		if n == 0 {
			i = pos + 2
			continue
		}
		a, b := lineStart+pos, lineStart+pos+n
		if a <= start && end <= b {
			return Block{Kind: "math", From: a, To: b, Source: line[pos+2 : pos+n-2]}, true
		}
		i = pos + n
	}

	// Check inline <img> or block-level HTML tag on the line.
	if blk, ok := inlineHTMLAt(norm, lineStart, lineEnd, start, end); ok {
		return blk, true
	}

	return Block{}, false
}

func nodeSpan(n interface{ Source() []text.Segment }, src []byte) (int, int) {
	segs := n.Source()
	if len(segs) == 0 {
		return 0, 0
	}
	return segs[0].Start, trimEOL(src, segs[len(segs)-1].Stop)
}

func codeBlockSpan(n *ast.CodeBlock, src []byte) (int, int) {
	if segs := n.Source(); len(segs) > 0 {
		return segs[0].Start, trimEOL(src, segs[len(segs)-1].Stop)
	}
	if n.Pos() >= 0 && n.Pos() < len(src) {
		return n.Pos(), trimEOL(src, len(src))
	}
	return 0, 0
}

func fencedBlock(norm string, from, to int, node *ast.CodeBlock, src []byte) (Block, bool) {
	// Must start at the beginning of a line (no leading quote/list prefix for view/chart/mermaid)
	// and must have a closing fence line.
	lineStart := strings.LastIndexByte(norm[:from], '\n') + 1
	alone := lineStart == from
	root := node.Parent() != nil && node.Parent().Kind() == ast.KindDocument

	blockText := norm[from:to]
	firstNL := strings.IndexByte(blockText, '\n')
	if firstNL < 0 {
		return Block{}, false
	}
	openLine := blockText[:firstNL]
	lastNL := strings.LastIndexByte(blockText, '\n')
	closeLine := blockText[lastNL+1:]
	if !isClosingFence(openLine, closeLine) {
		return Block{}, false
	}

	info := strings.TrimSpace(string(node.Info.Bytes(src)))
	lang := info
	if sp := strings.IndexAny(info, " \t"); sp >= 0 {
		lang = info[:sp]
	}

	body := ""
	if lastNL > firstNL {
		body = blockText[firstNL+1 : lastNL]
	}

	switch {
	case alone && root && info == "folio-view":
		return Block{Kind: "view", From: from, To: to, Source: body, ViewLayout: parseViewLayout(body)}, true
	case alone && root && info == "folio-chart":
		return Block{Kind: "chart", From: from, To: to, Source: body}, true
	case root && htmlEmbedInfo.MatchString(info):
		return Block{Kind: "interactive", From: from, To: to, Source: body}, true
	case alone && strings.EqualFold(lang, "mermaid"):
		return Block{Kind: "mermaid", From: from, To: to, Source: body, HasShape: true}, true
	}
	return Block{}, false
}

func isClosingFence(openLine, closeLine string) bool {
	trimmedOpen := strings.TrimLeft(openLine, " ")
	if len(trimmedOpen) < 3 || (trimmedOpen[0] != '`' && trimmedOpen[0] != '~') {
		return false
	}
	ch := trimmedOpen[0]
	openLen := 0
	for openLen < len(trimmedOpen) && trimmedOpen[openLen] == ch {
		openLen++
	}
	trimmedClose := strings.TrimSpace(closeLine)
	if len(trimmedClose) < openLen {
		return false
	}
	for i := 0; i < len(trimmedClose); i++ {
		if trimmedClose[i] != ch {
			return false
		}
	}
	return true
}

func parseViewLayout(source string) string {
	if strings.TrimSpace(source) == "" {
		return "table"
	}
	var m map[string]any
	if err := yaml.Unmarshal([]byte(source), &m); err != nil {
		return ""
	}
	raw, ok := m["layout"]
	if !ok {
		return "table"
	}
	layout, ok := raw.(string)
	if !ok || !validViewLayouts[layout] {
		return ""
	}
	return layout
}

func mathBody(block string) string {
	firstNL := strings.IndexByte(block, '\n')
	lastNL := strings.LastIndexByte(block, '\n')
	if firstNL < 0 || lastNL <= firstNL {
		return ""
	}
	return block[firstNL+1 : lastNL]
}

func tableSpan(t *east.Table, src []byte) (int, int) {
	if a, b := nodeSpan(t, src); a < b {
		return a, b
	}
	start, end := -1, -1
	_ = ast.Walk(t, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		if srcNode, ok := n.(interface{ Source() []text.Segment }); ok {
			if segs := srcNode.Source(); len(segs) > 0 {
				if start < 0 || segs[0].Start < start {
					start = segs[0].Start
				}
				if s := trimEOL(src, segs[len(segs)-1].Stop); s > end {
					end = s
				}
			}
		} else if pos := n.Pos(); pos >= 0 {
			if start < 0 || pos < start {
				start = pos
			}
		}
		return ast.WalkContinue, nil
	})
	if start < 0 {
		return 0, 0
	}
	// Expand to full line boundaries of the first and last table lines.
	for start > 0 && src[start-1] != '\n' {
		start--
	}
	if end < start {
		end = start
	}
	for end < len(src) && src[end] != '\n' {
		end++
	}
	return start, trimEOL(src, end)
}

func tableShape(t *east.Table) (cols, rows int) {
	for child := range t.Children() {
		rows++
		if cols == 0 {
			cols = child.ChildCount()
		}
	}
	return cols, rows
}

func galleryOnLine(norm string, lineStart, lineEnd, start, end int) (Block, bool) {
	line := norm[lineStart:lineEnd]
	firstIdx := strings.Index(line, "![")
	if firstIdx < 0 || !strings.Contains(line[firstIdx+2:], "![") {
		return Block{}, false
	}
	embeds := NewBlocks(line).Embeds
	if len(embeds) < 2 {
		return Block{}, false
	}
	if !listOrQuote.MatchString(line[:embeds[0].From]) {
		return Block{}, false
	}
	prev := embeds[0].From
	for _, e := range embeds {
		if strings.TrimSpace(line[prev:e.From]) != "" {
			return Block{}, false
		}
		if !IsPicture(embedTarget(line[e.From:e.To])) {
			return Block{}, false
		}
		prev = e.To
	}
	if strings.TrimSpace(line[prev:]) != "" {
		return Block{}, false
	}
	gFrom := lineStart + embeds[0].From
	gTo := lineStart + embeds[len(embeds)-1].To
	if gFrom <= start && end <= gTo {
		return Block{Kind: "gallery", From: gFrom, To: gTo, Source: norm[gFrom:gTo]}, true
	}
	return Block{}, false
}

func embedTarget(raw string) string {
	if strings.HasPrefix(raw, "![[") && strings.HasSuffix(raw, "]]") {
		inner := raw[3 : len(raw)-2]
		target, _, _ := strings.Cut(inner, "|")
		return strings.TrimSpace(strings.TrimSuffix(target, `\`))
	}
	// ![alt](url ...)
	if open := strings.Index(raw, "]("); open >= 0 {
		rest := strings.TrimSpace(raw[open+2 : len(raw)-1])
		if strings.HasPrefix(rest, "<") {
			if close := strings.IndexByte(rest, '>'); close > 0 {
				return decoded(rest[1:close])
			}
		}
		if sp := strings.IndexAny(rest, " \t"); sp >= 0 {
			rest = rest[:sp]
		}
		return decoded(rest)
	}
	return ""
}

func inlineHTMLAt(norm string, lineStart, lineEnd, start, end int) (Block, bool) {
	line := norm[lineStart:lineEnd]
	for _, loc := range inlineImgTag.FindAllStringIndex(line, -1) {
		a, b := lineStart+loc[0], lineStart+loc[1]
		if a <= start && end <= b {
			return Block{Kind: "html", From: a, To: b, Source: norm[a:b], HasShape: true}, true
		}
	}
	for _, m := range blockHTMLTag.FindAllStringSubmatchIndex(line, -1) {
		a := lineStart + m[0]
		tag := strings.ToLower(line[m[2]:m[3]])
		if tag == "iframe" {
			continue
		}
		openTag := line[m[0]:m[1]]
		b := lineStart + m[1]
		if !strings.HasSuffix(openTag, "/>") && tag != "img" && tag != "hr" {
			closeStr := "</" + tag + ">"
			if closeIdx := bytes.Index(bytes.ToLower([]byte(line[m[1]:])), []byte(closeStr)); closeIdx >= 0 {
				b = lineStart + m[1] + closeIdx + len(closeStr)
			} else {
				continue
			}
		}
		if a <= start && end <= b {
			return Block{Kind: "html", From: a, To: b, Source: norm[a:b], HasShape: imgTagOnly.MatchString(norm[a:b])}, true
		}
	}
	return Block{}, false
}

// GuessHeight estimates a block's height in pixels when no prior size is known.
// Matches web/src/editor/render/guessHeight.ts.
func GuessHeight(b Block) int {
	lines := strings.Count(strings.TrimSpace(b.Source), "\n") + 1
	switch b.Kind {
	case "mermaid":
		return min(432, max(120, 40*lines))
	case "table":
		if b.Rows > 0 {
			return 40 * b.Rows
		}
		return 40*(lines-1) + 14
	case "math":
		return 60
	case "chart":
		return 300
	case "view", "interactive", "srcdoc", "gallery":
		return 240
	case "embed":
		file := strings.ToLower(linkedFile(b.Target))
		switch path.Ext(file) {
		case ".excalidraw":
			return 334
		case ".pdf":
			return 640
		}
		if IsPicture(b.Target) {
			return 0
		}
		return 240
	default:
		return 0
	}
}
