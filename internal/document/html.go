package document

import (
	"bytes"
	"slices"
	"strings"

	"golang.org/x/net/html"

	"folio/internal/markup"
)

// convertHTML turns an XHTML/HTML chapter or notebook HTML fragment into clean Markdown,
// returning the document <title> (if any) alongside the converted Markdown.
func convertHTML(body []byte) (title, md string, err error) {
	if markup.Tangled(body) {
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
	converted, err := markup.Markdown(doc)
	if err != nil {
		return title, "", err
	}
	return title, tidyText(converted), nil
}

var dropHTMLTags = []string{"script", "style", "template", "noscript", "svg", "iframe", "select", "textarea", "input", "audio", "video", "canvas"}

func tidyHTML(doc *html.Node) {
	var remove []*html.Node
	for n := range doc.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		switch {
		case slices.Contains(dropHTMLTags, n.Data), markup.HasAttr(n, "hidden"), markup.Attr(n, "aria-hidden") == "true":
			remove = append(remove, n)
		case n.Data == "img":
			// Strip inline base64 images and broken local book image refs; keep alt text if meaningful.
			alt := strings.TrimSpace(markup.Attr(n, "alt"))
			if alt == "" {
				remove = append(remove, n)
			} else {
				markup.ReplaceBy(n, "["+alt+"]")
			}
		case n.Data == "math", strings.HasSuffix(n.Data, ":math"):
			markup.ReplaceBy(n, markup.FormulaOf(n))
		case (n.Data == "sup" || n.Data == "a") && markup.IsSourceNumber(n, isInBook):
			markup.ReplaceBy(n, markup.SourceNumber(n))
		case n.Data == "a":
			href := strings.TrimSpace(markup.Attr(n, "href"))
			if !isInBook(href) {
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

// isInBook tells whether a link leads to another place in the same book, such as its notes.
func isInBook(href string) bool {
	low := strings.ToLower(strings.TrimSpace(href))
	return !strings.HasPrefix(low, "http://") && !strings.HasPrefix(low, "https://")
}
