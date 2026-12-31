package document

import (
	"bytes"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/JohannesKaufmann/html-to-markdown/v2/converter"
	"github.com/JohannesKaufmann/html-to-markdown/v2/plugin/base"
	"github.com/JohannesKaufmann/html-to-markdown/v2/plugin/commonmark"
	"github.com/JohannesKaufmann/html-to-markdown/v2/plugin/table"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

const (
	maxHTMLCells   = 100_000
	maxHTMLColumns = 1000
	maxHTMLNested  = 10
	// Elements of a chapter, with those that the parser adds. Each takes far more memory than
	// the few bytes of its tag.
	maxHTMLRepeated = 1_000_000
)

var htmlToMarkdown = newHTMLConverter()

func newHTMLConverter() *converter.Converter {
	c := converter.NewConverter(
		converter.WithEscapeMode(converter.EscapeModeDisabled),
		converter.WithPlugins(
			base.NewBasePlugin(),
			commonmark.NewCommonmarkPlugin(
				commonmark.WithListEndComment(false),
				commonmark.WithLinkEmptyContentBehavior(commonmark.LinkBehaviorSkip),
			),
			table.NewTablePlugin(
				table.WithCellPaddingBehavior(table.CellPaddingBehaviorMinimal),
				table.WithSkipEmptyRows(true),
				table.WithNewlineBehavior(table.NewlineBehaviorPreserve),
			),
		),
	)
	c.Register.PreRenderer(func(_ converter.Context, doc *html.Node) {
		cells := 0
		for n := range doc.Descendants() {
			if n.Data == "table" && n.Type == html.ElementNode {
				if size := htmlCellsOf(n, maxHTMLCells-cells); size < 0 {
					htmlOnlyText(n, "table", "thead", "tbody", "tfoot", "tr", "td", "th")
				} else {
					cells += size
				}
			}
		}
		htmlFlatten(doc, 0)
		htmlRaise(doc)
	}, converter.PriorityEarly)
	return c
}

// convertHTML turns an XHTML/HTML chapter or notebook HTML fragment into clean Markdown,
// returning the document <title> (if any) alongside the converted Markdown.
func convertHTML(body []byte) (title, md string, err error) {
	if htmlTangled(body) {
		return "", "", ErrTooLarge
	}
	doc, err := html.Parse(bytes.NewReader(body))
	if err != nil {
		return "", "", err
	}
	for n := range doc.Descendants() {
		if n.Type == html.ElementNode && n.Data == "title" && n.FirstChild != nil && n.Parent != nil && n.Parent.Data == "head" {
			title = cleanTitle(n.FirstChild.Data)
			break
		}
	}
	tidyHTML(doc)
	converted, err := htmlToMarkdown.ConvertNode(doc)
	if err != nil {
		return title, "", err
	}
	return title, tidyText(string(converted)), nil
}

var dropHTMLTags = []string{"script", "style", "template", "noscript", "svg", "iframe", "select", "textarea", "input", "audio", "video", "canvas"}

func tidyHTML(doc *html.Node) {
	var remove []*html.Node
	for n := range doc.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		switch {
		case slices.Contains(dropHTMLTags, n.Data), htmlHasAttr(n, "hidden"), htmlAttr(n, "aria-hidden") == "true":
			remove = append(remove, n)
		case n.Data == "img":
			// Strip inline base64 images and broken local book image refs; keep alt text if meaningful.
			alt := strings.TrimSpace(htmlAttr(n, "alt"))
			if alt == "" {
				remove = append(remove, n)
			} else {
				htmlReplaceBy(n, "["+alt+"]")
			}
		case n.Data == "a":
			href := strings.TrimSpace(htmlAttr(n, "href"))
			low := strings.ToLower(href)
			if strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "https://") {
				n.Attr = []html.Attribute{{Key: "href", Val: href}}
			} else {
				// Flatten internal EPUB/fragment links to plain text so chapters stay clean.
				n.Data, n.DataAtom, n.Attr = "span", 0, nil
			}
		}
	}
	for _, n := range remove {
		if n.Parent != nil {
			n.Parent.RemoveChild(n)
		}
	}
}

func htmlReplaceBy(n *html.Node, text string) {
	for n.FirstChild != nil {
		n.RemoveChild(n.FirstChild)
	}
	n.Data, n.DataAtom, n.Attr = "span", 0, nil
	n.AppendChild(&html.Node{Type: html.TextNode, Data: text})
}

func htmlRaise(doc *html.Node) {
	for n := range doc.Descendants() {
		if n.Data == "sup" && n.Type == html.ElementNode && n.PrevSibling != nil && n.PrevSibling.Type == html.TextNode {
			before := n.PrevSibling.Data
			above := htmlTextOf(n)
			if before != "" && before[len(before)-1] >= '0' && before[len(before)-1] <= '9' && !strings.HasPrefix(above, "[") && strings.ContainsAny(above, "0123456789") {
				n.InsertBefore(&html.Node{Type: html.TextNode, Data: "^"}, n.FirstChild)
			}
		}
	}
}

func htmlCellsOf(tbl *html.Node, limit int) int {
	var widths []int
	row, widest := -1, 0
	for n := range tbl.Descendants() {
		switch n.Data {
		case "tr":
			row++
		case "td", "th":
			wide, high := htmlSpan(n, "colspan"), htmlSpan(n, "rowspan")
			for y := max(row, 0); high > 0; y, high = y+1, high-1 {
				if y >= len(widths) {
					widths = append(widths, make([]int, y+1-len(widths))...)
				}
				widths[y] += wide
				if widest = max(widest, widths[y]); widest > maxHTMLColumns || widest*len(widths) > limit {
					return -1
				}
			}
		}
	}
	return widest * len(widths)
}

func htmlSpan(cell *html.Node, name string) int {
	n, err := strconv.Atoi(htmlAttr(cell, name))
	if err != nil {
		return 1
	}
	return min(max(n, 1), maxHTMLCells)
}

func htmlFlatten(n *html.Node, deep int) {
	for inside := range n.ChildNodes() {
		here := deep
		if inside.Type == html.ElementNode && slices.Contains([]string{"ul", "ol", "blockquote"}, inside.Data) {
			if here++; here > maxHTMLNested {
				htmlOnlyText(inside, "ul", "ol", "li", "blockquote")
				continue
			}
		}
		htmlFlatten(inside, here)
	}
}

func htmlOnlyText(part *html.Node, names ...string) {
	plain := func(n *html.Node) {
		if n.Type == html.ElementNode && slices.Contains(names, n.Data) {
			n.Data, n.DataAtom, n.Attr = "div", atom.Div, nil
		}
	}
	plain(part)
	for n := range part.Descendants() {
		plain(n)
	}
}

var htmlFormatting = []string{"a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u"}

func htmlTangled(body []byte) bool {
	open := map[string]int{}
	all, repeated := 0, 0
	for z := html.NewTokenizer(bytes.NewReader(body)); ; {
		kind := z.Next()
		if kind == html.ErrorToken {
			return false
		}
		if kind == html.TextToken {
			continue // <b/> does count: it stays open like <b>.
		}
		if repeated++; repeated > maxHTMLRepeated {
			return true
		}
		if kind == html.CommentToken || kind == html.DoctypeToken {
			continue
		}
		tag, _ := z.TagName()
		name := string(tag)
		switch {
		case !slices.Contains(htmlFormatting, name):
			if repeated += all; repeated > maxHTMLRepeated {
				return true
			}
		case kind == html.EndTagToken:
			if open[name] > 0 {
				open[name]--
				all--
			}
		case name != "a" && name != "nobr" || open[name] == 0:
			open[name]++
			all++
		}
	}
}

func htmlTextOf(n *html.Node) string {
	var out strings.Builder
	for inside := range n.Descendants() {
		if inside.Type == html.TextNode {
			out.WriteString(inside.Data)
		}
	}
	return out.String()
}

func htmlHasAttr(n *html.Node, name string) bool {
	return slices.ContainsFunc(n.Attr, func(a html.Attribute) bool { return a.Key == name })
}

func htmlAttr(n *html.Node, name string) string {
	for _, a := range n.Attr {
		if a.Key == name {
			return a.Val
		}
	}
	return ""
}

// errUnused avoids unused-import churn if needed; keep file clean.
var _ = errors.New
