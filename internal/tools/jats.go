package tools

import (
	"bytes"
	"cmp"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
)

// PubMed Central has millions of papers for free, and turns programs away from its
// pages. For them it has an interface of its own, with the text as XML in the format
// of journals (JATS).

const pubMed = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"

var (
	pmcPage = regexp.MustCompile(`(?i)^https?://(?:(?:www\.)?ncbi\.nlm\.nih\.gov/pmc|pmc\.ncbi\.nlm\.nih\.gov|(?:www\.)?europepmc\.org)/articles?/(?:pmc/)?(?:pmc)?(\d+)`)

	errOnlyBrowser = problem("source_unavailable", "The site lets only a person with a browser read this. Try another copy or another source.")
)

// pmcAddress is the page of a paper there, for any address of it.
func pmcAddress(address string) (page, number string) {
	m := pmcPage.FindStringSubmatch(address)
	if m == nil {
		return "", ""
	}
	return "https://pmc.ncbi.nlm.nih.gov/articles/PMC" + m[1] + "/", m[1]
}

// fetchPMC gets the text of a paper.
func (a *WebAccess) fetchPMC(ctx context.Context, page, number string) (source, error) {
	// It allows three requests in a second.
	if err := a.pubMedTurn.take(ctx); err != nil {
		return source{}, err
	}
	a.pubMedTurn.pass(a.pause / 2)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.pubMed+"/efetch.fcgi?db=pmc&id="+number, nil)
	if err != nil {
		return source{}, err
	}
	req.Header.Set("User-Agent", userAgent)
	res, err := a.search.Do(req)
	if err != nil {
		return source{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return source{}, fmt.Errorf("PubMed Central answered with %d", res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 2*maxPage))
	if err != nil {
		return source{}, err
	}
	out := source{url: page}
	if out.webPage, err = readArticle(body); err != nil {
		return source{}, err
	}
	return out, nil
}

// What is in an article beside its text.
var aroundArticle = []string{
	"journal-meta", "article-id", "article-categories", "contrib-id", "aff", "aff-alternatives", "author-notes", "pub-history", "history",
	"permissions", "self-uri", "custom-meta-group", "counts", "volume", "issue", "issue-id", "fpage", "lpage", "elocation-id",
	"funding-group", "article-version", "related-article", "supplementary-material", "graphic", "inline-graphic", "ack", "etal", "sub-article", "response",
}

// What a reference needs, when it comes as data and not as a text, and an author.
var ofReference = []string{"person-group", "name", "string-name", "collab", "surname", "given-names", "article-title", "source", "year", "italic", "sup", "sub"}

// Its elements in HTML. The others only give their text.
var articleTags = map[string]string{
	"p": "p", "italic": "em", "bold": "strong", "sup": "sup", "sub": "sub", "list": "ul", "list-item": "li", "disp-quote": "blockquote",
	"table": "table", "thead": "thead", "tbody": "tbody", "tr": "tr", "th": "th", "td": "td", "fig": "div", "table-wrap": "div", "ref": "li", "ref-list": "ul",
}

// readArticle makes Markdown of an article. An error says that it has only an entry,
// because the publisher doesn't give the text to programs.
func readArticle(body []byte) (webPage, error) {
	in := xml.NewDecoder(bytes.NewReader(body))
	in.Strict, in.Entity = false, xml.HTMLEntity
	hasTeX := bytes.Contains(body, []byte("<tex-math")) // Then each formula is there twice.
	var (
		page    webPage
		out     strings.Builder
		open    []string // the elements around the place
		depth   int      // of sections
		authors int
		text    bool // whether it has any
		within  = func(name string) bool { return slices.Contains(open, name) }
		parent  = func() string {
			if len(open) < 2 {
				return ""
			}
			return open[len(open)-2]
		}
		date []string
	)
	for {
		token, err := in.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return webPage{}, err
		}
		switch t := token.(type) {
		case xml.StartElement:
			name := t.Name.Local
			has := func(value string) bool {
				return slices.ContainsFunc(t.Attr, func(a xml.Attr) bool { return a.Value == value })
			}
			skip := slices.Contains(aroundArticle, name)
			switch {
			case name == "math":
				if skip = hasTeX; !skip {
					var formula mathML
					if err := formula.UnmarshalXML(in, t); err != nil {
						return webPage{}, err
					}
					if within("title-group") {
						page.title += formula.line()
					} else {
						out.WriteString(html.EscapeString(formula.line()))
					}
					continue
				}
			case name == "pub-date":
				skip = len(date) > 0 // On paper it often came later.
			case name == "pub-id":
				skip = !has("doi")
			case within("contrib"):
				skip = !slices.Contains(ofReference, name)
			case within("mixed-citation"):
				skip = name == "etal"
			case within("element-citation"):
				skip = !slices.Contains(ofReference, name)
			}
			if skip {
				if err := in.Skip(); err != nil {
					return webPage{}, err
				}
				continue
			}
			open = append(open, name)
			switch name {
			case "sec":
				depth++
			case "contrib":
				if authors++; authors > 1 {
					out.WriteString(", ")
				}
			case "break":
				out.WriteString("<br>")
			case "abstract":
				out.WriteString("<h2>Abstract</h2>")
			case "body":
				text = true
			case "ref-list":
				out.WriteString("<h2>References</h2>")
			case "title":
				if parent() != "ref-list" && parent() != "caption" {
					fmt.Fprintf(&out, "<h%d>", min(max(depth, 1)+1, 6))
				}
			case "label":
				if parent() == "fig" || parent() == "table-wrap" {
					out.WriteString("<strong>")
				}
			case "pub-id":
				out.WriteString("https://doi.org/")
			case "xref":
				if has("bibr") {
					out.WriteString("[")
					open[len(open)-1] = "cited"
				}
			}
			if tag := articleTags[name]; tag != "" {
				out.WriteString("<" + tag)
				for _, a := range t.Attr {
					if a.Name.Local == "colspan" || a.Name.Local == "rowspan" {
						fmt.Fprintf(&out, ` %s="%s"`, a.Name.Local, html.EscapeString(a.Value))
					}
				}
				out.WriteString(">")
			}
		case xml.CharData:
			said := string(t)
			switch {
			case len(open) == 0:
			case within("pub-date"):
				if said = strings.TrimSpace(said); said != "" && len(date) < 3 && slices.Contains([]string{"year", "month", "day"}, open[len(open)-1]) {
					date = append(date, open[len(open)-1]+" "+said)
				}
			case within("title-group") && within("article-title"):
				page.title += said
			case within("tex-math"):
				// Each formula is a document of its own.
				if _, inside, ok := strings.Cut(said, `\begin{document}`); ok {
					said, _, _ = strings.Cut(inside, `\end{document}`)
				}
				out.WriteString(html.EscapeString(strings.TrimSpace(said)))
			case within("title-group") || open[len(open)-1] == "contrib-group" || open[len(open)-1] == "contrib" || open[len(open)-1] == "ref-list":
			case parent() == "ref-list" && open[len(open)-1] == "title", within("ref") && open[len(open)-1] == "label":
				if open[len(open)-1] == "label" {
					out.WriteString("[" + strings.Trim(said, "[]. ") + "] ")
				}
			default:
				out.WriteString(html.EscapeString(said))
			}
		case xml.EndElement:
			if len(open) == 0 {
				continue
			}
			name := open[len(open)-1]
			if tag := articleTags[name]; tag != "" {
				out.WriteString("</" + tag + ">")
			}
			switch name {
			case "sec":
				depth--
			case "title":
				if parent() != "ref-list" && parent() != "caption" {
					fmt.Fprintf(&out, "</h%d>", min(max(depth, 1)+1, 6))
				} else if parent() == "caption" {
					out.WriteString(" ")
				}
			case "label":
				if parent() == "fig" || parent() == "table-wrap" {
					out.WriteString("</strong> ")
				}
			case "cited":
				out.WriteString("]")
			case "surname":
				out.WriteString(" ")
			case "name", "string-name", "collab", "article-title", "source", "year":
				// The parts of a reference come without anything between them.
				if within("element-citation") {
					out.WriteString(", ")
				}
			}
			open = open[:len(open)-1]
		}
	}
	if !text {
		return webPage{}, errOnlyBrowser
	}
	markdown, err := toMarkdown.ConvertString(out.String())
	if err != nil {
		return webPage{}, err
	}
	page.title = unmarked(page.title)
	page.date = isoDate(date)
	page.text = strings.TrimSpace("# " + cmp.Or(page.title, "Untitled") + "\n\n" + strings.TrimSpace(markdown))
	return page, nil
}

// isoDate puts "day 7", "month 3" and "year 2020" in order.
func isoDate(parts []string) string {
	var date []string
	for _, name := range []string{"year", "month", "day"} {
		at := slices.IndexFunc(parts, func(part string) bool { return strings.HasPrefix(part, name) })
		if at < 0 {
			break
		}
		date = append(date, fmt.Sprintf("%02s", strings.TrimPrefix(parts[at], name+" ")))
	}
	return strings.Join(date, "-")
}
