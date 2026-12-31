package document

import (
	"bytes"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/net/html"

	"folio/internal/markup"
)

// maxLookDepth is how deep elements may be in others. The browser shows nothing of a page with
// far more.
const maxLookDepth = 24

// Elements of a chapter that stay. Of all others only what is in them does.
var chapterTags = map[string]bool{
	"p": true, "h1": true, "h2": true, "h3": true, "h4": true, "h5": true, "h6": true, "blockquote": true, "pre": true, "hr": true, "br": true,
	"ul": true, "ol": true, "li": true, "dl": true, "dt": true, "dd": true, "figure": true, "figcaption": true,
	"table": true, "caption": true, "thead": true, "tbody": true, "tfoot": true, "tr": true, "th": true, "td": true,
	"em": true, "i": true, "strong": true, "b": true, "u": true, "s": true, "del": true, "ins": true, "sub": true, "sup": true, "small": true,
	"code": true, "kbd": true, "samp": true, "var": true, "cite": true, "q": true, "mark": true, "ruby": true, "rt": true, "rp": true,
}

// chapterBoxes only group what is in them. One that has text of its own is a paragraph.
var chapterBoxes = []string{"div", "section", "article", "main", "header", "footer", "nav", "aside", "address", "center", "form", "fieldset", "hgroup", "body"}

func isBlock(n *html.Node) bool {
	if n.Type != html.ElementNode {
		return false
	}
	switch n.Data {
	case "p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "hr", "ul", "ol", "dl", "figure", "table":
		return true
	}
	return slices.Contains(chapterBoxes, n.Data)
}

// chapterLook shows a chapter with plain elements. Its name is the first heading.
func chapterLook(page []byte, dir string, album *album) Part {
	doc, err := html.Parse(bytes.NewReader(page))
	if err != nil {
		return Part{}
	}
	w := chapterWriter{dir: dir, album: album}
	w.inside(doc, 0)
	return Part{Name: cleanTitle(w.heading), HTML: w.out.String()}
}

type chapterWriter struct {
	dir     string
	album   *album
	out     bytes.Buffer
	heading string
	seen    int // how much of what was written can be seen
}

func (w *chapterWriter) inside(n *html.Node, depth int) {
	for child := range n.ChildNodes() {
		w.write(child, depth)
	}
}

func (w *chapterWriter) text(text string) {
	if strings.TrimSpace(text) != "" {
		w.seen++
	}
	w.out.WriteString(html.EscapeString(text))
}

func (w *chapterWriter) picture(src, alt string, width, height int) {
	if strings.TrimSpace(src) == "" {
		return
	}
	if picture, ok := w.album.picture(resolveRelPath(w.dir, src), alt, width, height); ok {
		w.seen++
		w.out.WriteString(picture.html())
	} else if alt = strings.TrimSpace(alt); alt != "" {
		w.text("[" + alt + "]")
	}
}

func (w *chapterWriter) write(n *html.Node, depth int) {
	switch {
	case n.Type == html.TextNode:
		w.text(n.Data)
		return
	case n.Type != html.ElementNode:
		return
	case n.Data == "svg":
		// A cover is often a picture in a drawing that only gives it its size.
		for inside := range n.Descendants() {
			if inside.Type == html.ElementNode && inside.Data == "image" {
				w.picture(markup.Attr(inside, "href"), "", 0, 0)
			}
		}
		return
	case n.Data == "head", slices.Contains(dropHTMLTags, n.Data), markup.HasAttr(n, "hidden"), markup.Attr(n, "aria-hidden") == "true":
		return
	case n.Data == "img":
		width, _ := strconv.Atoi(markup.Attr(n, "width"))
		height, _ := strconv.Atoi(markup.Attr(n, "height"))
		w.picture(markup.Attr(n, "src"), markup.Attr(n, "alt"), width, height)
		return
	case n.Data == "math", strings.HasSuffix(n.Data, ":math"):
		w.text(markup.FormulaOf(n))
		return
	case (n.Data == "sup" || n.Data == "a") && markup.IsSourceNumber(n, isInBook):
		w.out.WriteString("<sup>")
		w.text(strings.TrimSpace(markup.TextOf(n)))
		w.out.WriteString("</sup>")
		return
	}
	tag, attributes := "", ""
	switch href := strings.TrimSpace(markup.Attr(n, "href")); {
	case n.Data == "br" || n.Data == "hr":
		w.out.WriteString("<" + n.Data + ">")
		return
	case chapterTags[n.Data]:
		tag = n.Data
		for _, name := range []string{"colspan", "rowspan", "start"} {
			if size, err := strconv.Atoi(markup.Attr(n, name)); err == nil && size > 1 {
				attributes += fmt.Sprintf(` %s="%d"`, name, size)
			}
		}
	case n.Data == "a" && isWebAddress(href):
		tag, attributes = "a", ` href="`+html.EscapeString(href)+`"`
	case slices.Contains(chapterBoxes, n.Data) && !hasBlocks(n):
		tag = "p"
	}
	if tag == "" || depth >= maxLookDepth {
		w.inside(n, depth)
		return
	}
	start, seen := w.out.Len(), w.seen
	w.out.WriteString("<" + tag + attributes + ">")
	w.inside(n, depth+1)
	w.out.WriteString("</" + tag + ">")
	// Books make room with empty paragraphs. A cell keeps its place.
	if w.seen == seen && tag != "td" && tag != "th" {
		w.out.Truncate(start)
		w.out.WriteByte(' ')
		return
	}
	if w.heading == "" && len(tag) == 2 && tag[0] == 'h' {
		w.heading = markup.TextOf(n)
	}
}

func hasBlocks(n *html.Node) bool {
	for child := range n.ChildNodes() {
		if isBlock(child) {
			return true
		}
	}
	return false
}
