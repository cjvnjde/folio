package tools

import (
	"bytes"
	"errors"
	"net/url"
	"slices"
	"strings"

	"github.com/JohannesKaufmann/html-to-markdown/v2/converter"
	"golang.org/x/net/html"

	"folio/internal/markup"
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

// readPage takes the main part of a page, without the menus and all else around it.
func readPage(body []byte, at *url.URL) (webPage, error) {
	if markup.Tangled(body) {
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
		if n.Data == "main" || markup.Attr(n, "role") == "main" {
			if size := textSize(n); size > most {
				content, most = n, size
			}
		}
	}
	text, err := markup.Markdown(content, converter.WithDomain(from.String()))
	if err != nil {
		return webPage{}, err
	}
	if page.text = strings.TrimSpace(text); page.text == "" {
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
			if rel := strings.Fields(strings.ToLower(markup.Attr(n, "rel"))); slices.Contains(rel, "icon") && !strings.Contains(markup.Attr(n, "type"), "svg") && page.icon == "" {
				if to, err := at.Parse(markup.Attr(n, "href")); err == nil && webURL(to) && !strings.HasSuffix(to.Path, ".svg") {
					page.icon = to.String()
				}
			}
		case "base":
			if to, err := at.Parse(markup.Attr(n, "href")); err == nil && webURL(to) {
				from = to
			}
		case "meta":
			content := strings.TrimSpace(markup.Attr(n, "content"))
			// Some sites use both attributes at once, with a name for each reader.
			says := func(name string) bool { return markup.Attr(n, "property") == name || markup.Attr(n, "name") == name }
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
	if slices.Contains(aroundText, n.Data) || markup.Attr(n, "role") == "navigation" {
		return true
	}
	return slices.ContainsFunc(strings.Fields(markup.Attr(n, "class")), func(class string) bool { return slices.Contains(aroundClasses, class) })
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
		case isAround(n), markup.HasAttr(n, "hidden"), markup.Attr(n, "aria-hidden") == "true":
			remove = append(remove, n)
		case n.Data == "math":
			markup.ReplaceBy(n, markup.FormulaOf(n))
		case n.Data == "sup" && markup.IsSourceNumber(n):
			// As the number of a source it is no part of the word before it.
			markup.ReplaceBy(n, "["+strings.Trim(markup.TextOf(n), "[] ")+"]")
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
			if href := strings.TrimSpace(markup.Attr(n, "href")); href == "" || strings.HasPrefix(href, "#") || strings.HasPrefix(strings.ToLower(href), "javascript:") {
				n.Data, n.DataAtom, n.Attr = "span", 0, nil
			} else {
				n.Attr = []html.Attribute{{Key: "href", Val: href}}
			}
		case n.Data == "img":
			// Many pages load a picture only once it is in sight.
			src := markup.Attr(n, "src")
			if src == "" || strings.HasPrefix(src, "data:") {
				src = markup.Attr(n, "data-src")
			}
			if src == "" || strings.HasPrefix(src, "data:") {
				remove = append(remove, n)
			} else {
				n.Attr = []html.Attribute{{Key: "src", Val: src}, {Key: "alt", Val: markup.Attr(n, "alt")}}
			}
		}
	}
	for _, n := range remove {
		n.Parent.RemoveChild(n)
	}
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
