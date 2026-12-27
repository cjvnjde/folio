package tools

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"folio/internal/offset"
)

// Papers come from OpenAlex, an open index of scientific work in all fields. It knows
// who cites whom, and where a free copy is. It gives everyone an amount for each day.
// Crossref, which has the entries of the publishers, is there for when that is used up.

type papersArgs struct {
	Query     string `json:"query,omitempty" jsonschema:"A few terms of the field, not a question. \"exact phrase\", OR and NOT work. Or a DOI or arXiv number for that paper"`
	Citing    string `json:"citing,omitempty" jsonschema:"Only papers that cite this one: its url, DOI or arXiv number"`
	CitedBy   string `json:"citedBy,omitempty" jsonschema:"Only papers that this one cites"`
	SinceYear int    `json:"sinceYear,omitempty"`
	Page      int    `json:"page,omitempty" jsonschema:"2 for the results after the first ten, and so on"`
}

var searchPapers = Define(Tool{
	Name: "search_papers",
	Description: "Find scientific papers of all fields by words in them, or follow citations: citing finds newer work that builds on a paper, and citedBy what it builds on, the most cited first. " +
		"A result has the abstract, the number of citations and, if there are any, free: copies that open_url can read, the best first. Some sites refuse, so try the next one then. Abstracts leave out much, so read the papers that matter. Never put private notes in the query.",
	Activity: "Searching papers…", Did: "Searched papers for", Needs: []Scope{Web},
}, func(c *Call, in papersArgs) (Fields, error) {
	in.Query = strings.TrimSpace(in.Query)
	switch {
	case in.Query == "" && in.Citing == "" && in.CitedBy == "":
		return nil, problem("invalid_query", "Pass query, citing or citedBy.")
	case len(in.Query) > 512:
		return nil, problem("invalid_query", "Use a query of at most 512 bytes.")
	case in.Page < 0 || in.Page > 100:
		return nil, problem("invalid_arguments", "Use a page from 1 to 100.")
	}
	return c.Web.papers(c.Context, in)
})

// A Paper is one as a model gets it.
type Paper struct {
	Title     string   `json:"title"`
	Authors   string   `json:"authors,omitempty"`
	Date      string   `json:"date,omitempty"`
	Venue     string   `json:"venue,omitempty"`
	Type      string   `json:"type,omitempty"`
	URL       string   `json:"url"`
	Free      []string `json:"free,omitempty"`
	Citations int      `json:"citations"`
	Retracted bool     `json:"retracted,omitzero"`
	Abstract  string   `json:"abstract,omitempty"`
}

const (
	openAlex       = "https://api.openalex.org"
	crossref       = "https://api.crossref.org"
	papersPerPage  = 10
	abstractBytes  = 1500
	shownAuthors   = 4
	shownCopies    = 4
	paperTries     = 3
	openAlexFields = "id,doi,ids,title,publication_date,type,authorships,primary_location,best_oa_location,locations,cited_by_count,is_retracted,abstract_inverted_index"
)

var (
	doi       = regexp.MustCompile(`(?i)^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)?(10\.\d{4,9}/\S+)$`)
	arXiv     = regexp.MustCompile(`(?i)^(?:https?://(?:www\.|export\.)?arxiv\.org/(?:abs|pdf|html)/|arxiv:\s*|10\.48550/arxiv\.)?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?/\d{7})(?:v\d+)?(?:\.pdf)?$`)
	alexWork  = regexp.MustCompile(`(?i)^(?:https?://(?:api\.)?openalex\.org/(?:works/)?)?(w\d+)$`)
	markupTag = regexp.MustCompile(`<[^>]*>`)
	// The same somewhere in a text. A DOI can have brackets, and be in brackets.
	anyDOI   = regexp.MustCompile("(?i)\\b10\\.\\d{4,9}/(?:[^\\s\"'`<>\\\\()\\[\\]{}|,;#]|\\([^\\s\"\\\\()]*\\))+")
	anyArXiv = regexp.MustCompile(`(?i)arxiv(?:\.org/(?:abs|pdf|html)/|[.:]\s*)(\d{4}\.\d{4,5})`)

	errUsedUp = errors.New("the index of papers has no more searches today")
	errNoWork = problem("not_found", "The index doesn't know this paper. Search for its title.")
)

// workID is a paper as OpenAlex takes it, or empty for other words.
func workID(ref string) string {
	ref = strings.TrimSpace(ref)
	if m := doi.FindStringSubmatch(ref); m != nil {
		if number := arXiv.FindStringSubmatch(m[1]); number != nil {
			return "arxiv:" + number[1]
		}
		return "doi:" + m[1]
	}
	if m := arXiv.FindStringSubmatch(ref); m != nil {
		return "arxiv:" + m[1]
	}
	if m := alexWork.FindStringSubmatch(ref); m != nil {
		return strings.ToUpper(m[1])
	}
	return ""
}

// PapersIn returns the DOIs and the numbers of arXiv in a text, all in small letters.
func PapersIn(text string) []string {
	text = strings.NewReplacer("%2F", "/", "%2f", "/", "%28", "(", "%29", ")").Replace(text)
	var names []string
	for _, one := range anyDOI.FindAllString(text, -1) {
		if name := strings.ToLower(strings.TrimRight(one, ".:?!*_…")); !anyArXiv.MatchString(name) {
			names = append(names, name)
		}
	}
	for _, m := range anyArXiv.FindAllStringSubmatch(text, -1) {
		names = append(names, "arxiv:"+m[1])
	}
	slices.Sort(names)
	return slices.Compact(names)
}

var (
	lineBreak   = regexp.MustCompile(`\s*(?:\n|\\[nr])+\s*`) // also in JSON
	arXivNumber = regexp.MustCompile(`\b\d{4}\.\d{4,5}\b`)
)

// PapersSeen is PapersIn for a text that somebody read, where none may be missed: a PDF
// breaks a DOI at the end of a line, and lists of references write arXiv in many ways.
func PapersSeen(text string) []string {
	names := append(PapersIn(text), PapersIn(lineBreak.ReplaceAllString(text, ""))...)
	for _, number := range arXivNumber.FindAllString(text, -1) {
		names = append(names, "arxiv:"+number)
	}
	slices.Sort(names)
	return slices.Compact(names)
}

func (a *WebAccess) papers(ctx context.Context, in papersArgs) (Fields, error) {
	out := Fields{}
	list, err := a.openAlexPapers(ctx, in, out)
	if _, ok := AsProblem(err); ok {
		return nil, err
	}
	if err != nil {
		if in.Citing != "" || in.CitedBy != "" {
			return nil, problem("source_unavailable", "The index of citations can't be asked now. Search with other words, or go on without it and say so.")
		}
		if doi, isDOI := strings.CutPrefix(workID(in.Query), "doi:"); isDOI {
			list, err = a.crossrefPaper(ctx, doi)
		} else if workID(in.Query) == "" { // It would find other papers with another number.
			list, err = a.crossrefPapers(ctx, in)
		}
		if _, ok := AsProblem(err); ok {
			return nil, err
		}
		if err != nil {
			return nil, problem("source_unavailable", "The index of papers didn't answer. Use web_search, or go on without it and say so.")
		}
		out["note"] = "From Crossref, because the usual index can't be asked now. Free copies are missing here: look for them with web_search."
	}
	var found []WebResult
	for _, one := range list {
		for _, address := range append([]string{one.URL}, one.Free...) {
			found = append(found, WebResult{Title: one.Title, URL: address, Content: one.Abstract})
		}
	}
	a.remember(found)
	for _, one := range list {
		a.shelf.put(one.URL, func(s *source) { s.copies = one.Free })
	}
	out["results"] = list
	return out, nil
}

// An alexPaper is a work of OpenAlex.
type alexPaper struct {
	ID    string `json:"id"`
	DOI   string `json:"doi"`
	Title string `json:"title"`
	Date  string `json:"publication_date"`
	Type  string `json:"type"`
	IDs   struct {
		ArXiv string `json:"arxiv"`
		PMC   string `json:"pmcid"`
	} `json:"ids"`
	Authorships []struct {
		Author struct {
			Name string `json:"display_name"`
		} `json:"author"`
	} `json:"authorships"`
	Primary   *alexPlace       `json:"primary_location"`
	Best      *alexPlace       `json:"best_oa_location"`
	Places    []alexPlace      `json:"locations"`
	Citations int              `json:"cited_by_count"`
	Retracted bool             `json:"is_retracted"`
	Abstract  map[string][]int `json:"abstract_inverted_index"`
}

type alexPlace struct {
	Free   bool   `json:"is_oa"`
	PDF    string `json:"pdf_url"`
	Source *struct {
		Name string `json:"display_name"`
	} `json:"source"`
}

func (p alexPaper) paper() Paper {
	names := make([]string, len(p.Authorships))
	for i, one := range p.Authorships {
		names[i] = one.Author.Name
	}
	out := Paper{
		Title: unmarked(p.Title), Authors: someNames(names), Date: p.Date, Type: p.Type, URL: cmp.Or(p.DOI, p.IDs.ArXiv, p.ID),
		Citations: p.Citations, Retracted: p.Retracted, Abstract: shortened(inOrder(p.Abstract), abstractBytes),
	}
	if p.Primary != nil && p.Primary.Source != nil {
		out.Venue = p.Primary.Source.Name
	}
	add := func(address string) {
		if number, ok := strings.CutPrefix(workID(address), "arxiv:"); ok {
			address = "https://arxiv.org/pdf/" + number
		} else if entry, ok := pubMedAddress(address); ok {
			address = entry.page
		}
		if address != "" && len(out.Free) < shownCopies && !slices.Contains(out.Free, address) {
			out.Free = append(out.Free, address)
		}
	}
	// Publishers often turn programs away. These two don't.
	add(p.IDs.ArXiv)
	add(p.IDs.PMC)
	if p.Best != nil {
		add(p.Best.PDF)
	}
	for _, place := range p.Places {
		if place.Free {
			add(place.PDF)
		}
	}
	return out
}

// inOrder makes a text of an index that has the places of each word.
func inOrder(index map[string][]int) string {
	type placed struct {
		at   int
		word string
	}
	var words []placed
	for word, places := range index {
		for _, at := range places {
			words = append(words, placed{at, word})
		}
	}
	slices.SortFunc(words, func(a, b placed) int { return a.at - b.at })
	text := strings.Builder{}
	for i, one := range words {
		if i > 0 {
			text.WriteByte(' ')
		}
		text.WriteString(one.word)
	}
	return unmarked(text.String())
}

func (a *WebAccess) openAlexPapers(ctx context.Context, in papersArgs, out Fields) ([]Paper, error) {
	if id := workID(in.Query); id != "" && in.Citing == "" && in.CitedBy == "" {
		one, err := a.work(ctx, id)
		if err != nil {
			return nil, err
		}
		return []Paper{one.paper()}, nil
	}
	q := url.Values{"select": {openAlexFields}, "per_page": {strconv.Itoa(papersPerPage)}}
	if in.Page > 1 {
		q.Set("page", strconv.Itoa(in.Page))
	}
	var filter []string
	for _, by := range []struct{ name, ref string }{{"cites", in.Citing}, {"cited_by", in.CitedBy}} {
		if by.ref == "" {
			continue
		}
		id := workID(by.ref)
		if id == "" {
			return nil, problem("invalid_arguments", "Name the paper by its url, DOI or arXiv number.")
		}
		one, err := a.work(ctx, id)
		if err != nil {
			return nil, err
		}
		filter = append(filter, by.name+":"+workID(one.ID))
		out["of"] = unmarked(one.Title)
	}
	if in.SinceYear > 0 {
		filter = append(filter, fmt.Sprintf("from_publication_date:%d-01-01", in.SinceYear))
	}
	if len(filter) > 0 {
		q.Set("filter", strings.Join(filter, ","))
	}
	if in.Query != "" {
		q.Set("search", in.Query)
	} else {
		q.Set("sort", "cited_by_count:desc")
	}
	var found struct {
		Meta struct {
			Count int `json:"count"`
		} `json:"meta"`
		Results []alexPaper `json:"results"`
	}
	if err := a.askOpenAlex(ctx, "/works?"+q.Encode(), &found); err != nil {
		return nil, err
	}
	out["total"] = found.Meta.Count
	list := []Paper{}
	for _, one := range found.Results {
		if paper := one.paper(); paper.Title != "" {
			list = append(list, paper)
		}
	}
	return list, nil
}

// work looks up a single paper, which costs nothing.
func (a *WebAccess) work(ctx context.Context, id string) (alexPaper, error) {
	var one alexPaper
	err := a.askOpenAlex(ctx, "/works/"+url.PathEscape(id)+"?select="+openAlexFields, &one)
	return one, err
}

func (a *WebAccess) askOpenAlex(ctx context.Context, path string, into any) error {
	header := http.Header{}
	if a.papersKey != "" {
		header.Set("Authorization", "Bearer "+a.papersKey)
	}
	for try := 1; ; try++ {
		status, limits, err := a.getJSON(ctx, a.openAlex+path, header, into)
		switch {
		case err != nil:
			return err
		case status == http.StatusOK:
			return nil
		case status == http.StatusNotFound:
			return errNoWork
		case status != http.StatusTooManyRequests:
			return fmt.Errorf("the index of papers answered with %d", status)
		}
		// It allows some requests in a second, and some in a day.
		if left, err := strconv.Atoi(limits.Get("X-RateLimit-Remaining")); err == nil && left < 10 || try == paperTries {
			return errUsedUp
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Duration(try) * a.pause):
		}
	}
}

func (a *WebAccess) crossrefPapers(ctx context.Context, in papersArgs) ([]Paper, error) {
	q := url.Values{
		"query.bibliographic": {in.Query}, "rows": {strconv.Itoa(papersPerPage)},
		"select": {"DOI,title,author,issued,container-title,type,is-referenced-by-count,abstract"},
	}
	if in.Page > 1 {
		q.Set("offset", strconv.Itoa((in.Page-1)*papersPerPage))
	}
	if in.SinceYear > 0 {
		q.Set("filter", fmt.Sprintf("from-pub-date:%d", in.SinceYear))
	}
	var found struct {
		Message struct {
			Items []crossrefWork `json:"items"`
		} `json:"message"`
	}
	if err := a.askCrossref(ctx, "?"+q.Encode(), &found); err != nil {
		return nil, err
	}
	return crossrefList(found.Message.Items), nil
}

// crossrefPaper looks up a single paper. Its search would find others for a DOI.
func (a *WebAccess) crossrefPaper(ctx context.Context, doi string) ([]Paper, error) {
	var found struct {
		Message crossrefWork `json:"message"`
	}
	if err := a.askCrossref(ctx, "/"+url.PathEscape(doi), &found); err != nil {
		return nil, err
	}
	list := crossrefList([]crossrefWork{found.Message})
	if len(list) == 0 {
		return nil, errNoWork
	}
	return list, nil
}

func (a *WebAccess) askCrossref(ctx context.Context, what string, into any) error {
	// It wants one search at a time.
	if err := a.crossrefTurn.take(ctx); err != nil {
		return err
	}
	defer a.crossrefTurn.pass(a.pause)
	status, _, err := a.getJSON(ctx, a.crossref+"/works"+what, nil, into)
	if status == http.StatusNotFound {
		return errNoWork
	}
	if err == nil && status != http.StatusOK {
		err = fmt.Errorf("Crossref answered with %d", status)
	}
	return err
}

type crossrefWork struct {
	DOI       string   `json:"DOI"`
	Title     []string `json:"title"`
	Venue     []string `json:"container-title"`
	Type      string   `json:"type"`
	Citations int      `json:"is-referenced-by-count"`
	Abstract  string   `json:"abstract"`
	Author    []struct {
		Given  string `json:"given"`
		Family string `json:"family"`
		Name   string `json:"name"`
	} `json:"author"`
	Issued struct {
		Parts [][]int `json:"date-parts"`
	} `json:"issued"`
}

func crossrefList(works []crossrefWork) []Paper {
	list := []Paper{}
	for _, one := range works {
		if len(one.Title) == 0 {
			continue
		}
		names := make([]string, len(one.Author))
		for i, author := range one.Author {
			names[i] = cmp.Or(author.Name, strings.TrimSpace(author.Given+" "+author.Family))
		}
		paper := Paper{
			Title: unmarked(one.Title[0]), Authors: someNames(names), Type: one.Type, URL: "https://doi.org/" + one.DOI,
			Citations: one.Citations, Abstract: shortened(unmarked(one.Abstract), abstractBytes),
		}
		if len(one.Venue) > 0 {
			paper.Venue = unmarked(one.Venue[0])
		}
		if len(one.Issued.Parts) > 0 {
			var date []string
			for _, part := range one.Issued.Parts[0] {
				if part > 0 { // An unknown one is null.
					date = append(date, fmt.Sprintf("%02d", part))
				}
			}
			paper.Date = strings.Join(date, "-")
		}
		list = append(list, paper)
	}
	return list
}

// getJSON asks one of the two services.
func (a *WebAccess) getJSON(ctx context.Context, address string, header http.Header, into any) (int, http.Header, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return 0, nil, err
	}
	if header != nil {
		req.Header = header.Clone()
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", userAgent)
	res, err := a.search.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return res.StatusCode, res.Header, nil
	}
	return res.StatusCode, res.Header, readJSON(io.LimitReader(res.Body, 8<<20), into)
}

func someNames(names []string) string {
	names = slices.DeleteFunc(names, func(name string) bool { return name == "" })
	if len(names) > shownAuthors {
		return fmt.Sprintf("%s and %d more", strings.Join(names[:shownAuthors-1], ", "), len(names)-shownAuthors+1)
	}
	return strings.Join(names, ", ")
}

// unmarked takes the tags out of a title or an abstract.
func unmarked(text string) string {
	return strings.Join(strings.Fields(html.UnescapeString(markupTag.ReplaceAllString(text, " "))), " ")
}

func shortened(text string, size int) string {
	if len(text) <= size {
		return text
	}
	return offset.Left(text, size-len("…")) + "…"
}
