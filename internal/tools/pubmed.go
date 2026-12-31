package tools

import (
	"cmp"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"folio/internal/markup"
)

// PubMed has the abstracts of nearly all papers in medicine, and PubMed Central has
// millions of papers for free. Both turn programs away from their pages. For them there
// is an interface, with the text as XML: a paper in the format of journals (jats.go), and
// an abstract in one of its own.

const pubMed = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"

var (
	pmcPage    = regexp.MustCompile(`(?i)^https?://(?:(?:www\.)?ncbi\.nlm\.nih\.gov/pmc|pmc\.ncbi\.nlm\.nih\.gov|(?:www\.)?europepmc\.org)/articles?/(?:pmc/)?(?:pmc)?(\d+)`)
	pubMedPage = regexp.MustCompile(`(?i)^https?://(?:pubmed\.ncbi\.nlm\.nih\.gov|(?:www\.)?ncbi\.nlm\.nih\.gov/(?:m/)?pubmed)/(\d+)(?:[/?#]|$)`)
	// The interface itself, for what it has about one paper.
	pubMedData = regexp.MustCompile(`(?i)^https?://eutils\.ncbi\.nlm\.nih\.gov/entrez/eutils/(?:efetch|esummary)\.fcgi\?`)
	pubMedID   = regexp.MustCompile(`(?i)^\s*(?:pmc)?(\d+)\s*$`)
	fourDigits = regexp.MustCompile(`\d{4}`)
)

// A pubMedEntry is a paper in PubMed Central, or an abstract in PubMed.
type pubMedEntry struct {
	db, number string // as the interface names them
	page       string // for people
}

// pubMedAddress finds the entry for any address of it.
func pubMedAddress(address string) (pubMedEntry, bool) {
	var db, number string
	if m := pmcPage.FindStringSubmatch(address); m != nil {
		db, number = "pmc", m[1]
	} else if m := pubMedPage.FindStringSubmatch(address); m != nil {
		db, number = "pubmed", m[1]
	} else if pubMedData.MatchString(address) {
		at, err := url.Parse(address)
		if err != nil {
			return pubMedEntry{}, false
		}
		// One address can also ask for many, which have no page together.
		q := at.Query()
		if m := pubMedID.FindStringSubmatch(q.Get("id")); m != nil && len(q["id"]) == 1 {
			db, number = strings.ToLower(q.Get("db")), m[1]
		}
	}
	switch db {
	case "pmc":
		return pubMedEntry{db, number, "https://pmc.ncbi.nlm.nih.gov/articles/PMC" + number + "/"}, true
	case "pubmed":
		return pubMedEntry{db, number, "https://pubmed.ncbi.nlm.nih.gov/" + number + "/"}, true
	}
	return pubMedEntry{}, false
}

// fetchPubMed gets the text of an entry.
func (a *WebAccess) fetchPubMed(ctx context.Context, entry pubMedEntry) (source, error) {
	// It allows three requests in a second.
	if err := a.pubMedTurn.take(ctx); err != nil {
		return source{}, err
	}
	a.pubMedTurn.pass(a.pause / 2)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.pubMed+"/efetch.fcgi?db="+entry.db+"&id="+entry.number, nil)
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
		return source{}, fmt.Errorf("PubMed answered with %d", res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 2*maxPage))
	if err != nil {
		return source{}, err
	}
	read := readArticle
	if entry.db == "pubmed" {
		read = readAbstract
	}
	out := source{url: entry.page, html: true}
	if out.webPage, err = read(body); err != nil {
		return source{}, err
	}
	return out, nil
}

// What PubMed has about a paper, or about a chapter of a book.
type pubMedPaper struct {
	Title   plainXML `xml:"ArticleTitle"`
	Authors []struct {
		Last  string   `xml:"LastName"`
		First string   `xml:"ForeName"`
		Group plainXML `xml:"CollectiveName"`
	} `xml:"AuthorList>Author"`
	Journal  string     `xml:"Journal>Title"`
	Volume   string     `xml:"Journal>JournalIssue>Volume"`
	Issue    string     `xml:"Journal>JournalIssue>Issue"`
	Pages    string     `xml:"Pagination>MedlinePgn"`
	Printed  pubMedDate `xml:"Journal>JournalIssue>PubDate"`
	Online   pubMedDate `xml:"ArticleDate"`
	Types    []string   `xml:"PublicationTypeList>PublicationType"`
	Abstract []plainXML `xml:"Abstract>AbstractText"`

	Book        plainXML   `xml:"Book>BookTitle"`
	Contributed pubMedDate `xml:"ContributionDate"`
	InBook      pubMedDate `xml:"Book>PubDate"`
}

type pubMedDate struct {
	Year, Month, Day string
	Words            string `xml:"MedlineDate"` // instead of the others, such as "1975 Jun-Jul"
}

func (d pubMedDate) year() string { return cmp.Or(d.Year, fourDigits.FindString(d.Words)) }

func (d pubMedDate) String() string {
	month := d.Month
	if named, err := time.Parse("Jan", month); err == nil {
		month = strconv.Itoa(int(named.Month()))
	}
	var parts []string
	for _, one := range [][2]string{{"year", d.year()}, {"month", month}, {"day", d.Day}} {
		if one[1] != "" {
			parts = append(parts, one[0]+" "+one[1])
		}
	}
	return isoDate(parts)
}

// plainXML is a text without its italics and the like. A formula in it becomes a line,
// and a part of an abstract starts with its name.
type plainXML string

func (p *plainXML) UnmarshalXML(in *xml.Decoder, start xml.StartElement) error {
	var out strings.Builder
	for _, a := range start.Attr {
		if a.Name.Local == "Label" && a.Value != "" {
			out.WriteString("**" + a.Value + ":** ")
		}
	}
	for open := 1; open > 0; {
		token, err := in.Token()
		if err != nil {
			return err
		}
		switch t := token.(type) {
		case xml.StartElement:
			if t.Name.Local == "sup" {
				var above plainXML
				if err := above.UnmarshalXML(in, t); err != nil {
					return err
				}
				if markup.IsRaised(out.String(), string(above)) {
					out.WriteString("^")
				}
				out.WriteString(string(above))
				continue
			}
			if t.Name.Local != "math" {
				open++
				continue
			}
			var formula markup.MathML
			if err := formula.UnmarshalXML(in, t); err != nil {
				return err
			}
			out.WriteString(formula.Line())
		case xml.CharData:
			out.Write(t)
		case xml.EndElement:
			open--
		}
	}
	*p = plainXML(strings.Join(strings.Fields(out.String()), " "))
	return nil
}

// readAbstract makes Markdown of an entry in PubMed.
func readAbstract(body []byte) (webPage, error) {
	var found struct {
		Entries []struct {
			Paper   *pubMedPaper `xml:"MedlineCitation>Article"`
			Chapter *pubMedPaper `xml:"BookDocument"`
			Numbers []struct {
				Type  string `xml:"IdType,attr"`
				Value string `xml:",chardata"`
			} `xml:"PubmedData>ArticleIdList>ArticleId"`
		} `xml:",any"`
	}
	if err := xml.Unmarshal(body, &found); err != nil {
		return webPage{}, err
	}
	if len(found.Entries) == 0 {
		return webPage{}, errNoWork
	}
	entry := found.Entries[0]
	paper := cmp.Or(entry.Paper, entry.Chapter)
	if paper == nil {
		return webPage{}, errors.New("PubMed answered with something else")
	}
	page := webPage{
		title: strings.TrimSuffix(string(paper.Title), "."),
		date:  cmp.Or(paper.Online.String(), paper.Printed.String(), paper.Contributed.String(), paper.InBook.String()),
	}
	var authors []string
	for _, one := range paper.Authors {
		authors = append(authors, cmp.Or(string(one.Group), strings.TrimSpace(one.Last+" "+one.First)))
	}
	issue := paper.Volume
	if paper.Issue != "" {
		issue += "(" + paper.Issue + ")"
	}
	blocks := []string{
		"# " + cmp.Or(page.title, "Untitled"),
		joinSome(", ", authors...),
		joinSome(", ", cmp.Or(paper.Journal, string(paper.Book)), cmp.Or(paper.Printed.year(), paper.InBook.year()), issue, paper.Pages),
		// They tell a trial from a review, and that a paper was retracted.
		joinSome("; ", paper.Types...),
	}
	for _, one := range entry.Numbers {
		switch one.Type {
		case "doi":
			blocks = append(blocks, "https://doi.org/"+one.Value)
		case "pmc":
			if full, ok := pubMedAddress("https://pmc.ncbi.nlm.nih.gov/articles/" + one.Value); ok {
				blocks = append(blocks, "Full text: "+full.page)
			}
		}
	}
	blocks = append(blocks, "## Abstract")
	if len(paper.Abstract) == 0 {
		blocks = append(blocks, "PubMed has no abstract of it.")
	}
	for _, part := range paper.Abstract {
		blocks = append(blocks, string(part))
	}
	page.text = joinSome("\n\n", blocks...)
	return page, nil
}

// joinSome leaves out the parts that are empty.
func joinSome(between string, parts ...string) string {
	return strings.Join(slices.DeleteFunc(parts, func(part string) bool { return part == "" }), between)
}
