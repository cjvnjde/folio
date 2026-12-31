package tools

import (
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTavilyAndExaBackends(t *testing.T) {
	tavilySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer tv-key" {
			t.Errorf("unexpected tavily req: %s %v", r.Method, r.Header)
		}
		var body map[string]any
		if err := json.UnmarshalRead(r.Body, &body); err != nil {
			t.Fatal(err)
		}
		if body["query"] != "dense retrieval" || body["time_range"] != "week" {
			t.Errorf("unexpected tavily body: %+v", body)
		}
		fmt.Fprint(w, `{"results":[{"title":"Tavily Hit","url":"https://example.org/t","content":"Relevant snippet","published_date":"2026-10-01T12:00:00Z"}]}`)
	}))
	defer tavilySrv.Close()

	tb := &tavilyBackend{client: tavilySrv.Client(), endpoint: tavilySrv.URL, key: "tv-key"}
	results, err := tb.Search(t.Context(), WebSearch{Query: "dense retrieval", Since: "week", Page: 1})
	if err != nil || len(results) != 1 || results[0].Title != "Tavily Hit" || results[0].Date != "2026-10-01" {
		t.Fatalf("tavily: %+v %v", results, err)
	}

	exaSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("x-api-key") != "exa-key" {
			t.Errorf("unexpected exa req: %s %v", r.Method, r.Header)
		}
		var body map[string]any
		if err := json.UnmarshalRead(r.Body, &body); err != nil {
			t.Fatal(err)
		}
		if body["query"] != "neural search" || body["startPublishedDate"] == "" {
			t.Errorf("unexpected exa body: %+v", body)
		}
		fmt.Fprint(w, `{"results":[{"title":"Exa Hit","url":"https://example.org/e","publishedDate":"2026-11-05T00:00:00.000Z","highlights":["First highlight."]}]}`)
	}))
	defer exaSrv.Close()

	eb := &exaBackend{client: exaSrv.Client(), endpoint: exaSrv.URL, key: "exa-key"}
	results, err = eb.Search(t.Context(), WebSearch{Query: "neural search", Since: "month", Page: 1})
	if err != nil || len(results) != 1 || results[0].Title != "Exa Hit" || results[0].Content != "First highlight." || results[0].Date != "2026-11-05" {
		t.Fatalf("exa: %+v %v", results, err)
	}
}

func TestASearchServiceThatRefuses(t *testing.T) {
	status := http.StatusForbidden
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte("<html>"))
	}))
	defer srv.Close()
	for name, backend := range map[string]SearchBackend{
		"Brave":   &braveBackend{client: srv.Client(), endpoint: srv.URL, key: "wrong"},
		"SearXNG": &searxngBackend{client: srv.Client(), endpoint: srv.URL},
		"Tavily":  &tavilyBackend{client: srv.Client(), endpoint: srv.URL, key: "wrong"},
		"Exa":     &exaBackend{client: srv.Client(), endpoint: srv.URL, key: "wrong"},
	} {
		for code, want := range map[int]string{403: name + " answered with 403", 200: name + " answered without results that Folio can read"} {
			status = code
			if _, err := backend.Search(t.Context(), WebSearch{Query: "x"}); err == nil || err.Error() != want {
				t.Errorf("%d: %v, want %q", code, err, want)
			}
		}
	}
}

func TestKillSwitchBlocksDynamicSearchOverrides(t *testing.T) {
	a := NewWebAccess(WebConfig{SearchURL: NoSearch})
	a.ConfigureSearch(DynamicSearchConfig{Backend: "brave", Key: "secret", PapersDisabled: false})
	if a.SearchEnabled() {
		t.Fatal("AI_SEARCH_URL=off must keep web search disabled")
	}
	if a.PapersEnabled() {
		t.Fatal("AI_SEARCH_URL=off must keep paper search disabled")
	}
}

func TestDynamicSearchToggleAndPapersToggle(t *testing.T) {
	a := NewWebAccess(WebConfig{})
	if !a.PapersEnabled() {
		t.Fatal("papers should be enabled by default")
	}
	a.ConfigureSearch(DynamicSearchConfig{Backend: "tavily", Key: "k", PapersDisabled: true})
	if !a.SearchEnabled() {
		t.Fatal("expected tavily backend enabled")
	}
	if a.PapersEnabled() {
		t.Fatal("expected papers disabled")
	}
	for _, tool := range For(a) {
		if tool.Name == "search_papers" {
			t.Fatal("search_papers should be hidden when disabled")
		}
	}
	a.ConfigureSearch(DynamicSearchConfig{Backend: "off", PapersDisabled: false})
	if a.SearchEnabled() {
		t.Fatal("expected web search off")
	}
	if !a.PapersEnabled() {
		t.Fatal("expected papers re-enabled")
	}
}

func TestArXivHTMLFallsBackToPDFOn404(t *testing.T) {
	var seen []string
	a := NewWebAccess(WebConfig{})
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		seen = append(seen, r.URL.String())
		if strings.Contains(r.URL.Path, "/html/") {
			return &http.Response{StatusCode: 404, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("not found")), Request: r}, nil
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/plain"}}, Body: io.NopCloser(strings.NewReader("Fallback paper body")), Request: r}, nil
	})
	page, err := openPage(t, a, "https://arxiv.org/html/2401.12345", 0)
	if err != nil {
		t.Fatalf("expected fallback to succeed, got %v", err)
	}
	if len(seen) != 2 || seen[0] != "https://arxiv.org/html/2401.12345" || seen[1] != "https://arxiv.org/pdf/2401.12345" {
		t.Fatalf("unexpected fetch sequence: %v", seen)
	}
	if !strings.Contains(page["text"].(string), "Fallback paper body") {
		t.Fatalf("unexpected page: %+v", page)
	}
}

func TestArXivDirectFallbackAndSemanticScholar(t *testing.T) {
	c, _ := index(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/alex/works":
			w.WriteHeader(429)
		case strings.HasPrefix(r.URL.Path, "/alex/"):
			w.WriteHeader(404)
		case strings.HasPrefix(r.URL.Path, "/arxiv"):
			fmt.Fprint(w, `<?xml version="1.0" encoding="UTF-8"?><feed><entry><id>http://arxiv.org/abs/2612.00001v1</id><title>Brand New Preprint</title><summary>Fresh research abstract.</summary><published>2026-12-30T10:00:00Z</published><author><name>Jane Doe</name></author></entry></feed>`)
		case strings.HasPrefix(r.URL.Path, "/s2/paper/search"):
			if r.Header.Get("x-api-key") != "s2-secret" {
				w.WriteHeader(401)
				return
			}
			if strings.Contains(r.URL.Query().Get("fields"), "tldr") {
				w.WriteHeader(400)
				fmt.Fprint(w, `{"error":"Unrecognized or unsupported fields: [tldr]"}`)
				return
			}
			// Real Semantic Scholar responses include integer CorpusId and null optional fields.
			fmt.Fprint(w, `{"data":[{"paperId":"abc","externalIds":{"CorpusId":215415309,"ArXiv":"2501.00002"},"title":"S2 Result","authors":[{"name":"Ada"}],"year":null,"publicationDate":"2025-01-10","venue":"NeurIPS","publicationTypes":null,"citationCount":42,"influentialCitationCount":7,"abstract":"Full abstract.","openAccessPdf":null}]}`)
		case strings.HasPrefix(r.URL.Path, "/s2/paper/DOI:"):
			if r.Header.Get("x-api-key") != "s2-secret" {
				w.WriteHeader(401)
				return
			}
			if !strings.Contains(r.URL.Query().Get("fields"), "tldr") {
				t.Errorf("expected /paper/{id} lookup to request tldr, got fields=%q", r.URL.Query().Get("fields"))
			}
			fmt.Fprint(w, `{"paperId":"def","externalIds":{"CorpusId":123456,"DOI":"10.1234/s2"},"title":"S2 By DOI","authors":[{"name":"Grace"}],"year":2025,"citationCount":9,"influentialCitationCount":2,"tldr":{"text":"Short summary."},"abstract":"DOI abstract."}`)
		default:
			w.WriteHeader(503)
		}
	})

	// Direct arXiv API fallback on OpenAlex 404.
	out, err := searchPapers.Run(c, []byte(`{"query":"arXiv:2612.00001"}`))
	if err != nil {
		t.Fatalf("arXiv fallback failed: %v", err)
	}
	papers := out["results"].([]Paper)
	if len(papers) != 1 || papers[0].Title != "Brand New Preprint" || papers[0].Free[0] != "https://arxiv.org/html/2612.00001" {
		t.Fatalf("unexpected arXiv fallback: %+v", papers)
	}

	// Semantic Scholar /paper/search fallback when OpenAlex fails (integer CorpusId, no tldr param).
	c.Web.ConfigureSearch(DynamicSearchConfig{SemanticScholarKey: "s2-secret"})
	out, err = searchPapers.Run(c, []byte(`{"query":"transformer attention"}`))
	if err != nil {
		t.Fatalf("S2 fallback failed: %v", err)
	}
	papers = out["results"].([]Paper)
	if len(papers) != 1 || papers[0].InfluentialCitations != 7 || papers[0].Free[0] != "https://arxiv.org/html/2501.00002" {
		t.Fatalf("unexpected S2 search result: %+v", papers)
	}

	// Semantic Scholar /paper/{id} lookup supports tldr and integer CorpusId.
	one, err := c.Web.s2PaperByRef(t.Context(), "10.1234/s2")
	if err != nil {
		t.Fatalf("S2 by ref failed: %v", err)
	}
	if one.Title != "S2 By DOI" || one.TLDR != "Short summary." || one.URL != "https://doi.org/10.1234/s2" {
		t.Fatalf("unexpected S2 ref result: %+v", one)
	}
}

func TestOpenAlexKeyRemovedImmediatelyWithoutRestart(t *testing.T) {
	a := NewWebAccess(WebConfig{})
	a.ConfigureSearch(DynamicSearchConfig{OpenAlexKey: "oa-live-key"})
	if a.papersKey != "oa-live-key" {
		t.Fatalf("expected OpenAlex key set, got %q", a.papersKey)
	}
	a.ConfigureSearch(DynamicSearchConfig{OpenAlexKey: ""})
	if a.papersKey != "" {
		t.Fatalf("removed OpenAlex key still retained in memory: %q", a.papersKey)
	}

	// Server environment OpenAlex key is never cleared by Settings.
	b := NewWebAccess(WebConfig{PapersKey: "oa-env-key"})
	b.ConfigureSearch(DynamicSearchConfig{OpenAlexKey: ""})
	if b.papersKey != "oa-env-key" {
		t.Fatalf("env OpenAlex key should not be cleared: %q", b.papersKey)
	}
}
