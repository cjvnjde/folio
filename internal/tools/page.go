package tools

import (
	"bytes"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/JohannesKaufmann/html-to-markdown/v2/converter"
	"github.com/JohannesKaufmann/html-to-markdown/v2/plugin/base"
	"github.com/JohannesKaufmann/html-to-markdown/v2/plugin/commonmark"
	"github.com/JohannesKaufmann/html-to-markdown/v2/plugin/table"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"

	"folio/internal/offset"
)

// A webPage is what a model gets of an HTML page.
type webPage struct {
	title, date, picture string
	icon                 string // the address of the one that stands for the site
	text                 string // Markdown
}

// A main part with less text than this is a frame that a script fills.
const leastText = 400

const (
	// The tables of a page together. The converter writes every cell that they say they
	// have, and a few bytes can ask for billions.
	maxCells = 100_000
	// No table of a browser is wider.
	maxColumns = 1000
	// Lists and quotes in each other. Every line repeats the signs of all around it.
	maxNested = 10
)

var toMarkdown = newConverter()

func newConverter() *converter.Converter {
	c := converter.NewConverter(
		// A model reads it, so nothing has to survive a Markdown parser.
		converter.WithEscapeMode(converter.EscapeModeDisabled),
		converter.WithPlugins(
			base.NewBasePlugin(),
			commonmark.NewCommonmarkPlugin(commonmark.WithListEndComment(false), commonmark.WithLinkEmptyContentBehavior(commonmark.LinkBehaviorSkip)),
			table.NewTablePlugin(table.WithCellPaddingBehavior(table.CellPaddingBehaviorMinimal), table.WithSkipEmptyRows(true),
				// Without it, one line break in one cell makes a single line of the whole table.
				table.WithNewlineBehavior(table.NewlineBehaviorPreserve)),
		),
	)
	c.Register.PreRenderer(func(_ converter.Context, doc *html.Node) {
		cells := 0
		for n := range doc.Descendants() {
			if n.Data == "table" && n.Type == html.ElementNode {
				if size := cellsOf(n, maxCells-cells); size < 0 {
					onlyText(n, "table", "thead", "tbody", "tfoot", "tr", "td", "th")
				} else {
					cells += size
				}
			}
		}
		flatten(doc, 0)
		raise(doc)
	}, converter.PriorityEarly)
	return c
}

// raise marks the numbers that stand above the line after another one: 10^9 is not 109.
func raise(doc *html.Node) {
	for n := range doc.Descendants() {
		if n.Data == "sup" && n.Type == html.ElementNode && n.PrevSibling != nil && n.PrevSibling.Type == html.TextNode && isRaised(n.PrevSibling.Data, textOf(n)) {
			n.InsertBefore(&html.Node{Type: html.TextNode, Data: "^"}, n.FirstChild)
		}
	}
}

// isRaised tells whether a text above the line has another meaning than on it. The number
// of a source and the letters of 1st have not.
func isRaised(before, above string) bool {
	return before != "" && isDigit(before[len(before)-1]) && !strings.HasPrefix(above, "[") && strings.ContainsAny(above, "0123456789")
}

func isDigit(c byte) bool { return '0' <= c && c <= '9' }

// cellsOf counts the cells of a table, as many as it says that it has, or gives -1 for
// more than a limit.
func cellsOf(table *html.Node, limit int) int {
	var widths []int // of its rows
	row, widest := -1, 0
	for n := range table.Descendants() {
		switch n.Data {
		case "tr":
			row++
		case "td", "th":
			wide, high := span(n, "colspan"), span(n, "rowspan")
			for y := max(row, 0); high > 0; y, high = y+1, high-1 {
				if y >= len(widths) {
					widths = append(widths, make([]int, y+1-len(widths))...)
				}
				widths[y] += wide
				if widest = max(widest, widths[y]); widest > maxColumns || widest*len(widths) > limit {
					return -1
				}
			}
		}
	}
	return widest * len(widths)
}

// span is how many columns or rows a cell takes.
func span(cell *html.Node, name string) int {
	n, err := strconv.Atoi(attribute(cell, name))
	if err != nil {
		return 1
	}
	return min(max(n, 1), maxCells)
}

// flatten leaves only the text of lists and quotes that are too deep in others.
func flatten(n *html.Node, deep int) {
	for inside := range n.ChildNodes() {
		here := deep
		if inside.Type == html.ElementNode && slices.Contains([]string{"ul", "ol", "blockquote"}, inside.Data) {
			if here++; here > maxNested {
				onlyText(inside, "ul", "ol", "li", "blockquote")
				continue
			}
		}
		flatten(inside, here)
	}
}

// onlyText makes blocks without a meaning of these elements, in a part of a page.
func onlyText(part *html.Node, names ...string) {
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

// Elements that say how text looks. One that is not closed goes on in all blocks after
// it, and the parser adds it to each of them.
var formatting = []string{"a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u"}

// maxRepeated is how many elements a page may have, with those that the parser adds in this
// way. Each takes far more memory than the few bytes of its tag.
const maxRepeated = 1_000_000

// tangled tells whether the parser would make so many elements of a page that they fill
// the memory. A few kilobytes are enough for that, and the parser has no limit itself.
func tangled(body []byte) bool {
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
		if repeated++; repeated > maxRepeated {
			return true
		}
		if kind == html.CommentToken || kind == html.DoctypeToken {
			continue
		}
		tag, _ := z.TagName()
		name := string(tag)
		switch {
		case !slices.Contains(formatting, name):
			if repeated += all; repeated > maxRepeated {
				return true
			}
		case kind == html.EndTagToken:
			if open[name] > 0 {
				open[name]--
				all--
			}
		// A link ends where the next one starts.
		case name != "a" && name != "nobr" || open[name] == 0:
			open[name]++
			all++
		}
	}
}

// readPage takes the main part of a page, without the menus and all else around it.
func readPage(body []byte, at *url.URL) (webPage, error) {
	if tangled(body) {
		return webPage{}, errors.New("page is far larger than it looks")
	}
	doc, err := html.Parse(bytes.NewReader(body))
	if err != nil {
		return webPage{}, err
	}
	page, description, from := pageHead(doc, at)
	tidyPage(doc)
	content, most := doc, leastText
	for n := range doc.Descendants() {
		if n.Data == "main" || attribute(n, "role") == "main" {
			if size := textSize(n); size > most {
				content, most = n, size
			}
		}
	}
	text, err := toMarkdown.ConvertNode(content, converter.WithDomain(from.String()))
	if err != nil {
		return webPage{}, err
	}
	if page.text = strings.TrimSpace(string(text)); page.text == "" {
		page.text = description
	}
	return page, nil
}

// pageHead reads what a page says about itself, and the address that its links
// start from.
func pageHead(doc *html.Node, at *url.URL) (page webPage, description string, from *url.URL) {
	from = at
	for n := range doc.Descendants() {
		switch n.Data {
		case "title":
			// Drawings have titles too.
			if page.title == "" && n.FirstChild != nil && n.Parent.Data == "head" {
				page.title = offset.Left(strings.Join(strings.Fields(n.FirstChild.Data), " "), 300)
			}
		case "link":
			if rel := strings.Fields(strings.ToLower(attribute(n, "rel"))); slices.Contains(rel, "icon") && !strings.Contains(attribute(n, "type"), "svg") && page.icon == "" {
				if to, err := at.Parse(attribute(n, "href")); err == nil && webURL(to) && !strings.HasSuffix(to.Path, ".svg") {
					page.icon = to.String()
				}
			}
		case "base":
			if to, err := at.Parse(attribute(n, "href")); err == nil && webURL(to) {
				from = to
			}
		case "meta":
			content := strings.TrimSpace(attribute(n, "content"))
			// Some sites use both attributes at once, with a name for each reader.
			says := func(name string) bool { return attribute(n, "property") == name || attribute(n, "name") == name }
			switch {
			case says("article:published_time"):
				page.date = offset.Left(content, 40)
			case says("description"), says("og:description"):
				description = content
			case says("og:image"):
				if to, err := at.Parse(content); err == nil && content != "" && page.picture == "" && webURL(to) {
					page.picture = to.String()
				}
			}
		}
	}
	return page, description, from
}

// What is around the text of a page, or has none.
var aroundText = []string{"nav", "footer", "aside", "dialog", "script", "style", "template", "noscript", "svg", "iframe", "select", "textarea", "input"}

// The same as a class: menus and buttons of wikis, and what is not for paper either.
var aroundClasses = []string{"noprint", "no-print", "mw-portlet", "mw-editsection"}

func isAround(n *html.Node) bool {
	if slices.Contains(aroundText, n.Data) || attribute(n, "role") == "navigation" {
		return true
	}
	return slices.ContainsFunc(strings.Fields(attribute(n, "class")), func(class string) bool { return slices.Contains(aroundClasses, class) })
}

var headings = []string{"h1", "h2", "h3", "h4", "h5", "h6"}

// tidyPage leaves the text, its links and its pictures.
func tidyPage(doc *html.Node) {
	var remove []*html.Node
	for n := range doc.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		switch {
		case isAround(n), hasAttribute(n, "hidden"), attribute(n, "aria-hidden") == "true":
			remove = append(remove, n)
		case n.Data == "math":
			replaceBy(n, formulaOf(n))
		case n.Data == "sup" && isSourceNumber(n):
			// As the number of a source it is no part of the word before it.
			replaceBy(n, "["+strings.Trim(textOf(n), "[] ")+"]")
		case n.Data == "header":
			// The one of an article has its title.
			if !holds(n, "h1") {
				remove = append(remove, n)
			}
		case n.Data == "button":
			// Questions that open their answers are buttons in headings.
			if !slices.Contains(headings, n.Parent.Data) {
				remove = append(remove, n)
			}
		case n.Data == "a":
			// A link within the page leads nowhere for a model.
			if href := strings.TrimSpace(attribute(n, "href")); href == "" || strings.HasPrefix(href, "#") || strings.HasPrefix(strings.ToLower(href), "javascript:") {
				n.Data, n.DataAtom, n.Attr = "span", 0, nil
			} else {
				n.Attr = []html.Attribute{{Key: "href", Val: href}}
			}
		case n.Data == "img":
			// Many pages load a picture only once it is in sight.
			src := attribute(n, "src")
			if src == "" || strings.HasPrefix(src, "data:") {
				src = attribute(n, "data-src")
			}
			if src == "" || strings.HasPrefix(src, "data:") {
				remove = append(remove, n)
			} else {
				n.Attr = []html.Attribute{{Key: "src", Val: src}, {Key: "alt", Val: attribute(n, "alt")}}
			}
		}
	}
	for _, n := range remove {
		n.Parent.RemoveChild(n)
	}
}

// replaceBy puts a text in the place of an element.
func replaceBy(n *html.Node, text string) {
	for n.FirstChild != nil {
		n.RemoveChild(n.FirstChild)
	}
	n.Data, n.DataAtom, n.Attr = "span", 0, nil
	n.AppendChild(&html.Node{Type: html.TextNode, Data: text})
}

var numbersOnly = regexp.MustCompile(`^[\s\[]*\d[\d\s,;–-]*\]?\s*$`)

// isSourceNumber tells whether a raised number leads to a source at the end of the page.
func isSourceNumber(n *html.Node) bool {
	for inside := range n.Descendants() {
		if inside.Data == "a" && strings.HasPrefix(attribute(inside, "href"), "#") {
			return numbersOnly.MatchString(textOf(n))
		}
	}
	return false
}

func textOf(n *html.Node) string {
	var out strings.Builder
	for inside := range n.Descendants() {
		if inside.Type == html.TextNode {
			out.WriteString(inside.Data)
		}
	}
	return out.String()
}

func hasAttribute(n *html.Node, name string) bool {
	return slices.ContainsFunc(n.Attr, func(a html.Attribute) bool { return a.Key == name })
}

func attribute(n *html.Node, name string) string {
	for _, a := range n.Attr {
		if a.Key == name {
			return a.Val
		}
	}
	return ""
}

func holds(n *html.Node, name string) bool {
	for inside := range n.Descendants() {
		if inside.Data == name && inside.Type == html.ElementNode {
			return true
		}
	}
	return false
}

func textSize(n *html.Node) (size int) {
	for inside := range n.Descendants() {
		if inside.Type == html.TextNode {
			size += len(strings.TrimSpace(inside.Data))
		}
	}
	return size
}
