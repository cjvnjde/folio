package tools

import (
	"cmp"
	"context"
	"encoding/xml"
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
	case !c.Web.PapersEnabled():
		return nil, problem("unavailable", "Paper search is turned off in Settings.")
	}
	return c.Web.papers(c.Context, in)
})

// A Paper is one as a model gets it.
type Paper struct {
	Title                string   `json:"title"`
	Authors              string   `json:"authors,omitempty"`
	Date                 string   `json:"date,omitempty"`
	Venue                string   `json:"venue,omitempty"`
	Type                 string   `json:"type,omitempty"`
	URL                  string   `json:"url"`
	Free                 []string `json:"free,omitempty"`
	Citations            int      `json:"citations"`
	InfluentialCitations int      `json:"influentialCitations,omitzero"`
	Retracted            bool     `json:"retracted,omitzero"`
	TLDR                 string   `json:"tldr,omitempty"`
	Abstract             string   `json:"abstract,omitempty"`
}

const (
	openAlex           = "https://api.openalex.org"
	crossref           = "https://api.crossref.org"
	arxivAPI           = "https://export.arxiv.org/api/query"
	semanticScholarAPI = "https://api.semanticscholar.org/graph/v1"
	papersPerPage      = 10
	abstractBytes      = 1500
	shownAuthors       = 4
	shownCopies        = 4
	paperTries         = 3
	openAlexFields     = "id,doi,ids,title,publication_date,type,authorships,primary_location,best_oa_location,locations,cited_by_count,is_retracted,abstract_inverted_index"
	s2PaperFields      = "paperId,externalIds,title,authors,year,publicationDate,venue,publicationTypes,citationCount,influentialCitationCount,tldr,abstract,openAccessPdf"
	s2SearchFields     = "paperId,externalIds,title,authors,year,publicationDate,venue,publicationTypes,citationCount,influentialCitationCount,abstract,openAccessPdf"
)

var (
	doi       = regexp.MustCompile(`(?i)^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)?(10\.\d{4,9}/\S+)$`)
	arXiv     = regexp.MustCompile(`(?i)^(?:https?://(?:www\.|export\.)?arxiv\.org/(?:abs|pdf|html)/|arxiv:\s*|10\.48550/arxiv\.)?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?/\d{7})(?:v\d+)?(?:\.pdf)?$`)
	arXivHTML = regexp.MustCompile(`(?i)^https?://(?:www\.)?arxiv\.org/html/(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?/\d{7})(?:v\d+)?/?$`)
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

// arxivHTMLFallback turns an arXiv HTML URL into its PDF fallback URL when HTML is absent (404).
func arxivHTMLFallback(address string) (string, bool) {
	if m := arXivHTML.FindStringSubmatch(strings.TrimSpace(address)); m != nil {
		return "https://arxiv.org/pdf/" + m[1], true
	}
	return "", false
}

func (a *WebAccess) papers(ctx context.Context, in papersArgs) (Fields, error) {
	out := Fields{}
	list, err := a.openAlexPapers(ctx, in, out)
	// Brand-new arXiv preprints may not be in OpenAlex yet; fall back to arXiv API directly.
	if err == errNoWork && in.Citing == "" && in.CitedBy == "" {
		if number, isArXiv := strings.CutPrefix(workID(in.Query), "arxiv:"); isArXiv {
			if preprints, aErr := a.arxivPaper(ctx, number); aErr == nil && len(preprints) > 0 {
				list, err = preprints, nil
				out["note"] = "From arXiv directly (preprint not yet indexed in OpenAlex)."
			}
		}
	}
	if _, ok := AsProblem(err); ok {
		return nil, err
	}
	if err != nil {
		if in.Citing != "" || in.CitedBy != "" {
			return nil, problem("source_unavailable", "The index of citations can't be asked now. Search with other words, or go on without it and say so.")
		}
		// Try direct arXiv API for arXiv IDs when OpenAlex is unavailable.
		if number, isArXiv := strings.CutPrefix(workID(in.Query), "arxiv:"); isArXiv {
			if preprints, aErr := a.arxivPaper(ctx, number); aErr == nil && len(preprints) > 0 {
				list, err = preprints, nil
				out["note"] = "From arXiv directly, because OpenAlex is currently unavailable."
			}
		}
		// Try Semantic Scholar when a key is configured (adds TLDRs, influential citations, and OA links).
		if err != nil && a.semanticScholarKey() != "" {
			if s2List, s2Err := a.s2Papers(ctx, in); s2Err == nil && len(s2List) > 0 {
				list, err = s2List, nil
				out["note"] = "From Semantic Scholar, because OpenAlex is currently unavailable."
			}
		}
		if err != nil {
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
	} else if a.semanticScholarKey() != "" && len(list) == 1 && in.Citing == "" && in.CitedBy == "" {
		// Enrich single-paper lookup with Semantic Scholar TLDR & influential citations when a key is configured.
		if enriched, s2Err := a.s2PaperByRef(ctx, in.Query); s2Err == nil {
			if enriched.TLDR != "" {
				list[0].TLDR = enriched.TLDR
			}
			if enriched.InfluentialCitations > 0 {
				list[0].InfluentialCitations = enriched.InfluentialCitations
			}
		}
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
	addRaw := func(address string) {
		if address != "" && len(out.Free) < shownCopies && !slices.Contains(out.Free, address) {
			out.Free = append(out.Free, address)
		}
	}
	add := func(address string) {
		if number, ok := strings.CutPrefix(workID(address), "arxiv:"); ok {
			// Prefer arXiv HTML (LaTeX/MathML formulas & tables parse cleanly via formula.go),
			// with PDF right behind it as automatic fallback.
			addRaw("https://arxiv.org/html/" + number)
			addRaw("https://arxiv.org/pdf/" + number)
			return
		}
		if entry, ok := pubMedAddress(address); ok {
			address = entry.page
		}
		addRaw(address)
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

func (a *WebAccess) openAlexKey() string {
	a.mu.RLock()
	k := a.papersKey
	a.mu.RUnlock()
	return k
}

func (a *WebAccess) semanticScholarKey() string {
	a.mu.RLock()
	k := a.s2Key
	a.mu.RUnlock()
	return k
}

func (a *WebAccess) askOpenAlex(ctx context.Context, path string, into any) error {
	header := http.Header{}
	if key := a.openAlexKey(); key != "" {
		header.Set("Authorization", "Bearer "+key)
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

// arxivPaper queries the public arXiv Atom API directly for a single arXiv ID so brand-new
// preprints not yet indexed in OpenAlex are still discoverable.
func (a *WebAccess) arxivPaper(ctx context.Context, number string) ([]Paper, error) {
	if a.arxivAPI == "" {
		return nil, errors.New("arXiv API disabled")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.arxivAPI+"?id_list="+url.QueryEscape(number), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	res, err := a.search.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("arXiv API answered with %d", res.StatusCode)
	}
	var feed struct {
		Entries []struct {
			ID        string `xml:"id"`
			Title     string `xml:"title"`
			Summary   string `xml:"summary"`
			Published string `xml:"published"`
			DOI       string `xml:"doi"`
			Authors   []struct {
				Name string `xml:"name"`
			} `xml:"author"`
		} `xml:"entry"`
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 2<<20))
	if err != nil || xml.Unmarshal(body, &feed) != nil || len(feed.Entries) == 0 {
		return nil, errNoWork
	}
	entry := feed.Entries[0]
	title := strings.Join(strings.Fields(entry.Title), " ")
	// An error comes as an entry too, with the title "Error".
	if title == "" || strings.Contains(entry.ID, "/api/errors") {
		return nil, errNoWork
	}
	names := make([]string, len(entry.Authors))
	for i, auth := range entry.Authors {
		names[i] = strings.TrimSpace(auth.Name)
	}
	date, _, _ := strings.Cut(entry.Published, "T")
	pageURL := "https://arxiv.org/abs/" + number
	if strings.TrimSpace(entry.DOI) != "" {
		pageURL = "https://doi.org/" + strings.TrimSpace(entry.DOI)
	}
	return []Paper{{
		Title:    title,
		Authors:  someNames(names),
		Date:     date,
		Venue:    "arXiv",
		Type:     "preprint",
		URL:      pageURL,
		Free:     []string{"https://arxiv.org/html/" + number, "https://arxiv.org/pdf/" + number},
		Abstract: shortened(strings.Join(strings.Fields(entry.Summary), " "), abstractBytes),
	}}, nil
}

type s2Paper struct {
	PaperID     string         `json:"paperId"`
	ExternalIDs map[string]any `json:"externalIds"`
	Title       string         `json:"title"`
	Authors     []struct {
		Name string `json:"name"`
	} `json:"authors"`
	Year        int      `json:"year"`
	PubDate     string   `json:"publicationDate"`
	Venue       string   `json:"venue"`
	Types       []string `json:"publicationTypes"`
	Citations   int      `json:"citationCount"`
	Influential int      `json:"influentialCitationCount"`
	TLDR        *struct {
		Text string `json:"text"`
	} `json:"tldr"`
	Abstract      string `json:"abstract"`
	OpenAccessPDF *struct {
		URL string `json:"url"`
	} `json:"openAccessPdf"`
}

func (p s2Paper) toPaper() Paper {
	names := make([]string, len(p.Authors))
	for i, a := range p.Authors {
		names[i] = a.Name
	}
	doiVal, _ := p.ExternalIDs["DOI"].(string)
	arxivVal, _ := p.ExternalIDs["ArXiv"].(string)
	pageURL := "https://www.semanticscholar.org/paper/" + p.PaperID
	if doiVal != "" {
		pageURL = "https://doi.org/" + doiVal
	} else if arxivVal != "" {
		pageURL = "https://arxiv.org/abs/" + arxivVal
	}
	date := p.PubDate
	if date == "" && p.Year > 0 {
		date = strconv.Itoa(p.Year)
	}
	var free []string
	addFree := func(u string) {
		if u != "" && len(free) < shownCopies && !slices.Contains(free, u) {
			free = append(free, u)
		}
	}
	if arxivVal != "" {
		addFree("https://arxiv.org/html/" + arxivVal)
		addFree("https://arxiv.org/pdf/" + arxivVal)
	}
	if p.OpenAccessPDF != nil {
		addFree(p.OpenAccessPDF.URL)
	}
	out := Paper{
		Title:                unmarked(p.Title),
		Authors:              someNames(names),
		Date:                 date,
		Venue:                p.Venue,
		URL:                  pageURL,
		Free:                 free,
		Citations:            p.Citations,
		InfluentialCitations: p.Influential,
		Abstract:             shortened(unmarked(p.Abstract), abstractBytes),
	}
	if len(p.Types) > 0 {
		out.Type = strings.ToLower(p.Types[0])
	}
	if p.TLDR != nil {
		out.TLDR = shortened(unmarked(p.TLDR.Text), 400)
	}
	return out
}

func (a *WebAccess) s2Headers() http.Header {
	h := http.Header{}
	if key := a.semanticScholarKey(); key != "" {
		h.Set("x-api-key", key)
	}
	return h
}

func (a *WebAccess) s2PaperByRef(ctx context.Context, ref string) (Paper, error) {
	if a.s2API == "" {
		return Paper{}, errors.New("Semantic Scholar disabled")
	}
	id := workID(ref)
	var lookup string
	switch {
	case strings.HasPrefix(id, "doi:"):
		lookup = "DOI:" + strings.TrimPrefix(id, "doi:")
	case strings.HasPrefix(id, "arxiv:"):
		lookup = "ARXIV:" + strings.TrimPrefix(id, "arxiv:")
	default:
		return Paper{}, errNoWork
	}
	var one s2Paper
	status, _, err := a.getJSON(ctx, a.s2API+"/paper/"+url.PathEscape(lookup)+"?fields="+url.QueryEscape(s2PaperFields), a.s2Headers(), &one)
	if err != nil {
		return Paper{}, err
	}
	if status == http.StatusNotFound {
		return Paper{}, errNoWork
	}
	if status != http.StatusOK || one.Title == "" {
		return Paper{}, fmt.Errorf("Semantic Scholar answered with %d", status)
	}
	return one.toPaper(), nil
}

func (a *WebAccess) s2Papers(ctx context.Context, in papersArgs) ([]Paper, error) {
	if a.s2API == "" {
		return nil, errors.New("Semantic Scholar disabled")
	}
	if id := workID(in.Query); strings.HasPrefix(id, "doi:") || strings.HasPrefix(id, "arxiv:") {
		one, err := a.s2PaperByRef(ctx, in.Query)
		if err != nil {
			return nil, err
		}
		return []Paper{one}, nil
	}
	q := url.Values{
		"query":  {in.Query},
		"limit":  {strconv.Itoa(papersPerPage)},
		"fields": {s2SearchFields},
	}
	if in.Page > 1 {
		q.Set("offset", strconv.Itoa((in.Page-1)*papersPerPage))
	}
	if in.SinceYear > 0 {
		q.Set("year", fmt.Sprintf("%d-", in.SinceYear))
	}
	var found struct {
		Data []s2Paper `json:"data"`
	}
	status, _, err := a.getJSON(ctx, a.s2API+"/paper/search?"+q.Encode(), a.s2Headers(), &found)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("Semantic Scholar answered with %d", status)
	}
	list := make([]Paper, 0, len(found.Data))
	for _, one := range found.Data {
		if one.Title != "" {
			list = append(list, one.toPaper())
		}
	}
	return list, nil
}

// TestPapersAccess verifies OpenAlex (and optionally Semantic Scholar) credentials with one cheap query.
func (a *WebAccess) TestPapersAccess(ctx context.Context, openAlexKey, s2Key string) (int, error) {
	clone := &WebAccess{
		openAlex:     a.openAlex,
		crossref:     a.crossref,
		arxivAPI:     a.arxivAPI,
		s2API:        a.s2API,
		papersKey:    strings.TrimSpace(openAlexKey),
		s2Key:        strings.TrimSpace(s2Key),
		pause:        time.Millisecond,
		crossrefTurn: make(turn, 1),
		pubMedTurn:   make(turn, 1),
		search:       a.search,
	}
	out := Fields{}
	list, err := clone.openAlexPapers(ctx, papersArgs{Query: "attention is all you need"}, out)
	if err != nil {
		return 0, err
	}
	if clone.s2Key != "" {
		if _, err := clone.s2Papers(ctx, papersArgs{Query: "attention is all you need"}); err != nil {
			return 0, err
		}
	}
	return len(list), nil
}
