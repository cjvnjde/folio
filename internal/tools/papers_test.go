package tools

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestTheNameOfAPaper(t *testing.T) {
	for ref, want := range map[string]string{
		"10.18653/v1/2023.acl-long.99":                  "doi:10.18653/v1/2023.acl-long.99",
		"https://doi.org/10.1145/3748304":               "doi:10.1145/3748304",
		"doi: 10.1145/3748304":                          "doi:10.1145/3748304",
		"https://doi.org/10.48550/arXiv.2410.21242":     "arxiv:2410.21242",
		"https://arxiv.org/pdf/2212.10496v2.pdf":        "arxiv:2212.10496",
		"arXiv:hep-th/9901001":                          "arxiv:hep-th/9901001",
		" 2212.10496 ":                                  "arxiv:2212.10496",
		"https://openalex.org/W4385565351":              "W4385565351",
		"w4385565351":                                   "W4385565351",
		"dense retrieval":                               "",
		"https://doi.org/10.1145/3748304 and much more": "",
		"3.14": "",
	} {
		if got := workID(ref); got != want {
			t.Errorf("%q is %q, want %q", ref, got, want)
		}
	}
}

// index answers as OpenAlex and as Crossref do, and notes what it was asked for.
func index(t *testing.T, answer func(w http.ResponseWriter, r *http.Request)) (*Call, *[]string) {
	t.Helper()
	asked := new([]string)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		q.Del("select")
		*asked = append(*asked, r.URL.Path+" "+q.Encode())
		answer(w, r)
	}))
	t.Cleanup(server.Close)
	a := NewWebAccess(WebConfig{PapersKey: " papers "})
	a.openAlex, a.crossref, a.arxivAPI, a.s2API, a.pause = server.URL+"/alex", server.URL+"/crossref", server.URL+"/arxiv", server.URL+"/s2", 0
	return &Call{Context: t.Context(), Web: a}, asked
}

const (
	hyde = `{"id":"https://openalex.org/W1","doi":"https://doi.org/10.1000/hyde","ids":{"arxiv":"https://arxiv.org/abs/2212.10496","pmcid":"https://www.ncbi.nlm.nih.gov/pmc/articles/6206141"},"title":"Precise <i>Zero-Shot</i> Retrieval &amp; more",
"publication_date":"2023-01-01","type":"conference-paper","authorships":[{"author":{"display_name":"A"}},{"author":{"display_name":"B"}},{"author":{"display_name":"C"}},{"author":{"display_name":"D"}},{"author":{"display_name":"E"}}],
"primary_location":{"source":{"display_name":"ACL"}},"best_oa_location":{"pdf_url":"https://publisher.example/a.pdf","source":null},"locations":[{"is_oa":true,"pdf_url":"https://publisher.example/a.pdf"},{"is_oa":true,"pdf_url":"https://arxiv.org/pdf/2212.10496v1"},{"is_oa":false,"pdf_url":"https://closed.example/a.pdf"},{"is_oa":true,"pdf_url":null},{"is_oa":true,"pdf_url":"https://library.example/a.pdf"}],"cited_by_count":1500,"is_retracted":false,
"abstract_inverted_index":{"works":[1],"It":[0],"well,":[2],"it":[3],"does.":[4]}}`
	bare2 = `{"id":"https://openalex.org/W2","doi":null,"ids":{},"title":"Old","publication_date":"1999-05-01","authorships":[],"primary_location":null,"best_oa_location":null,"cited_by_count":2,"is_retracted":true,"abstract_inverted_index":null}`
)

func TestPapers(t *testing.T) {
	c, asked := index(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer papers" || r.Header.Get("User-Agent") != userAgent {
			t.Error(r.Header)
		}
		switch r.URL.Path {
		case "/alex/works/arxiv:2212.10496", "/alex/works/doi:10.1000/hyde":
			fmt.Fprint(w, hyde)
		case "/alex/works":
			fmt.Fprintf(w, `{"meta":{"count":12},"results":[%s,%s,{"id":"https://openalex.org/W3","title":null}]}`, hyde, bare2)
		default:
			w.WriteHeader(404)
		}
	})
	first := Paper{
		Title: "Precise Zero-Shot Retrieval & more", Authors: "A, B, C and 2 more", Date: "2023-01-01", Venue: "ACL", Type: "conference-paper",
		URL: "https://doi.org/10.1000/hyde", Free: []string{"https://arxiv.org/html/2212.10496", "https://arxiv.org/pdf/2212.10496", "https://pmc.ncbi.nlm.nih.gov/articles/PMC6206141/", "https://publisher.example/a.pdf"}, Citations: 1500, Abstract: "It works well, it does.",
	}
	second := Paper{Title: "Old", Date: "1999-05-01", URL: "https://openalex.org/W2", Citations: 2, Retracted: true}
	for _, tc := range []struct {
		args, asked string
		want        Fields
	}{
		{`{"query":"dense retrieval","sinceYear":2020,"page":2}`, "/alex/works filter=from_publication_date%3A2020-01-01&page=2&per_page=10&search=dense+retrieval", Fields{"total": 12, "results": []Paper{first, second}}},
		{`{"query":"arXiv:2212.10496v3"}`, "/alex/works/arxiv:2212.10496 ", Fields{"results": []Paper{first}}},
		{`{"citing":"https://doi.org/10.1000/hyde"}`, "/alex/works/doi:10.1000/hyde |/alex/works filter=cites%3AW1&per_page=10&sort=cited_by_count%3Adesc", Fields{"total": 12, "of": first.Title, "results": []Paper{first, second}}},
		{`{"citedBy":"2212.10496","query":"bert"}`, "/alex/works/arxiv:2212.10496 |/alex/works filter=cited_by%3AW1&per_page=10&search=bert", Fields{"total": 12, "of": first.Title, "results": []Paper{first, second}}},
	} {
		*asked = nil
		out, err := searchPapers.Run(c, []byte(tc.args))
		if err != nil || !reflect.DeepEqual(out, tc.want) || strings.Join(*asked, "|") != tc.asked {
			t.Errorf("%s: %v\n%+v\n%q", tc.args, err, out, *asked)
		}
	}
	// An abstract is enough to cite from, also when the paper can't be opened.
	for _, address := range append(first.Free, first.URL) {
		if got, err := c.Web.Quoted(t.Context(), address, "works well"); got.Title != first.Title || !got.Found || err != nil {
			t.Error(got, err)
		}
	}
	for args, code := range map[string]string{
		`{}`:                       "invalid_query",
		`{"query":"10.1234/none"}`: "not_found",
		`{"citing":"a good one"}`:  "invalid_arguments",
		`{"query":"a","page":-1}`:  "invalid_arguments",
	} {
		_, err := searchPapers.Run(c, []byte(args))
		if problem, ok := AsProblem(err); !ok || problem.Code != code {
			t.Errorf("%s: %v", args, err)
		}
	}
}

func TestPapersWithoutTheIndex(t *testing.T) {
	tries, left := 0, "500"
	c, asked := index(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/crossref/works" {
			tries++
			w.Header().Set("X-RateLimit-Remaining", left)
			w.WriteHeader(429)
			return
		}
		if r.Header.Get("Authorization") != "" {
			t.Error("Crossref got the key")
		}
		fmt.Fprint(w, `{"message":{"items":[{"DOI":"10.1000/a","title":["One"],"container-title":["Films"],"type":"journal-article","is-referenced-by-count":3,"abstract":"<jats:p>It is\nslow.</jats:p>","author":[{"given":"A","family":"B"},{"name":"A group"}],"issued":{"date-parts":[[2025,8]]}},{"DOI":"10.1000/b"}]}}`)
	})
	want := []Paper{{Title: "One", Authors: "A B, A group", Date: "2025-08", Venue: "Films", Type: "journal-article", URL: "https://doi.org/10.1000/a", Citations: 3, Abstract: "It is slow."}}
	for _, once := range []bool{false, true} {
		out, err := searchPapers.Run(c, []byte(`{"query":"slow films","sinceYear":2024,"page":3}`))
		if err != nil || !reflect.DeepEqual(out["results"], want) || out["note"] == nil {
			t.Error(out, err)
		}
		if at := slices.Index(*asked, "/crossref/works filter=from-pub-date%3A2024&offset=20&query.bibliographic=slow+films&rows=10"); at < 0 {
			t.Error(*asked)
		}
		if once && tries != 1 || !once && tries != paperTries {
			t.Errorf("tried %d times", tries)
		}
		// Nothing is left for today, so there is no point in trying again.
		tries, left = 0, "0"
	}
	if _, err := searchPapers.Run(c, []byte(`{"citing":"10.1000/a"}`)); err == nil || !strings.Contains(err.Error(), "citations") {
		t.Error(err)
	}
}

// Crossref finds other papers for a DOI or a number, so it is asked for this one only.
func TestAPaperByItsNumberWithoutTheIndex(t *testing.T) {
	c, asked := index(t, func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/crossref/works/") {
			w.WriteHeader(503)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/invented") {
			w.WriteHeader(404)
			return
		}
		fmt.Fprint(w, `{"message":{"DOI":"10.1038/a(1)","title":["One"],"issued":{"date-parts":[[null]]}}}`)
	})
	out, err := searchPapers.Run(c, []byte(`{"query":"https://doi.org/10.1038/a(1)"}`))
	if want := []Paper{{Title: "One", URL: "https://doi.org/10.1038/a(1)"}}; err != nil || !reflect.DeepEqual(out["results"], want) {
		t.Error(out, err)
	}
	if out, err := searchPapers.Run(c, []byte(`{"query":"10.1038/invented"}`)); err != errNoWork {
		t.Error(out, err)
	}
	before := len(*asked)
	if out, err := searchPapers.Run(c, []byte(`{"query":"arXiv:1706.03762"}`)); err == nil || err == errNoWork || len(*asked) != before+2 {
		t.Error(out, err, *asked)
	}
}

func TestAnErrorOfArXivIsNoPaper(t *testing.T) {
	c, _ := index(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/arxiv" {
			w.WriteHeader(404)
			return
		}
		fmt.Fprint(w, `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/api/errors#incorrect_id_format_for_1234.12345</id><title>Error</title><summary>incorrect id format for 1234.12345</summary></entry></feed>`)
	})
	if out, err := searchPapers.Run(c, []byte(`{"query":"arXiv:1234.12345"}`)); err != errNoWork {
		t.Error(out, err)
	}
}

// Words from the free copy count for the paper, whose own page has only a summary.
func TestAQuoteFromAnotherCopy(t *testing.T) {
	c, _ := index(t, func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"id":"https://openalex.org/W1","doi":"https://doi.org/10.1000/a","title":"One","ids":{"arxiv":"https://arxiv.org/abs/1706.03762"}}`)
	})
	if _, err := searchPapers.Run(c, []byte(`{"query":"10.1000/a"}`)); err != nil {
		t.Fatal(err)
	}
	c.Web.keep("https://arxiv.org/pdf/1706.03762", source{url: "https://arxiv.org/pdf/1706.03762", webPage: webPage{text: "We reach 28.4 BLEU."}})
	c.Web.keep("https://doi.org/10.1000/a", source{url: "https://journal.example/a", webPage: webPage{text: "We propose something."}})
	for quote, found := range map[string]bool{"We reach 28.4 BLEU": true, "We propose something": true, "We reach 30 BLEU": false} {
		if got, err := c.Web.Quoted(t.Context(), "https://doi.org/10.1000/a", quote); err != nil || got.Found != found || got.Title != "One" {
			t.Errorf("%s: %+v %v", quote, got, err)
		}
	}
}

// A run that the owner stops must not stay in the line for a service.
func TestWaitingForATurnEndsWithTheRun(t *testing.T) {
	c, asked := index(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(500) })
	for name, wait := range map[string]struct {
		turn turn
		ask  func(ctx context.Context) error
	}{
		"Crossref": {c.Web.crossrefTurn, func(ctx context.Context) error {
			_, err := c.Web.crossrefPapers(ctx, papersArgs{Query: "slow films"})
			return err
		}},
		"PubMed": {c.Web.pubMedTurn, func(ctx context.Context) error {
			_, err := c.Web.fetchPubMed(ctx, pubMedEntry{db: "pubmed", number: "1"})
			return err
		}},
	} {
		if err := wait.turn.take(t.Context()); err != nil {
			t.Fatal(err)
		}
		ctx, stop := context.WithCancel(t.Context())
		done := make(chan error, 1)
		go func() { done <- wait.ask(ctx) }()
		stop()
		select {
		case err := <-done:
			if !errors.Is(err, context.Canceled) {
				t.Error(name, err)
			}
		case <-time.After(5 * time.Second):
			t.Error(name, "still waits")
		}
	}
	if len(*asked) > 0 {
		t.Error(*asked)
	}
}

func TestNoPapersWithoutASearch(t *testing.T) {
	has := func(cfg WebConfig) bool {
		return slices.ContainsFunc(For(NewWebAccess(cfg)), func(t Tool) bool { return t.Name == searchPapers.Name })
	}
	if !has(WebConfig{}) || has(WebConfig{SearchURL: NoSearch}) {
		t.Error("the owner's choice doesn't count")
	}
}

func TestPapersInAText(t *testing.T) {
	for text, want := range map[string][]string{
		`{"text":"[Lee, 2020](https://doi.org/10.1016/S0140-6736(20)30183-5).\n- next"}`:           {"10.1016/s0140-6736(20)30183-5"},
		"see https://doi.org/10.1016%2FS0140-6736%2820%2930183-5, and (doi: 10.1111/medu.14025).":  {"10.1016/s0140-6736(20)30183-5", "10.1111/medu.14025"},
		"https://arxiv.org/pdf/2212.10496v2.pdf is 10.48550/arXiv.2212.10496 and arXiv:2212.10496": {"arxiv:2212.10496"},
		"**10.1111/medu.14025** and 10.1111/MEDU.14025.":                                           {"10.1111/medu.14025"},
		"https://www.frontiersin.org/articles/10.3389/fpsyg.2019.00012/full":                       {"10.3389/fpsyg.2019.00012/full"},
		"Version 10.12/3 of 2212.10496 costs 10.5000 euros, or 3110.1234/5.":                       nil,
	} {
		if got := PapersIn(text); !slices.Equal(got, want) {
			t.Errorf("%s: %q", text, got)
		}
	}
}

func TestPapersThatWereRead(t *testing.T) {
	for text, want := range map[string]string{
		"CoRR, abs/1706.03762, 2017":                             "arxiv:1706.03762",
		"arXiv preprint 1706.03762":                              "arxiv:1706.03762",
		"doi 10.18653/v1/2020.\nacl-main.703.":                   "10.18653/v1/2020.acl-main.703",
		`{"text":"10.1038/s41586-\n020-2649-2"}`:                 "10.1038/s41586-020-2649-2",
		"https://www.biorxiv.org/content/10.1101/2020.05#page=4": "10.1101/2020.05",
	} {
		if got := PapersSeen(text); !slices.Contains(got, want) {
			t.Errorf("%q: %q", text, got)
		}
	}
}
