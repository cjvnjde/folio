package tools

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// SearchBackend queries one external web search service.
type SearchBackend interface {
	Search(ctx context.Context, in WebSearch) ([]WebResult, error)
}

// DynamicSearchConfig configures WebAccess at runtime from Settings → AI → Search.
// Server environment variables (AI_SEARCH_URL, AI_SEARCH_API_KEY, AI_PAPERS_API_KEY)
// take precedence and AI_SEARCH_URL=off always stays a hard kill-switch.
type DynamicSearchConfig struct {
	// Backend is "", "off", "auto", "brave", "searxng", "tavily", "exa", or "openrouter".
	Backend string
	// URL is the endpoint for SearXNG.
	URL string
	// Key is the API key for Brave, Tavily, or Exa.
	Key string
	// DialContext restricts outbound connections (e.g. secrets.SafeDialer for Settings URLs).
	DialContext func(ctx context.Context, network, address string) (net.Conn, error)

	// Paper search controls.
	PapersDisabled     bool
	OpenAlexKey        string
	SemanticScholarKey string
}

func newSearchClient(dial func(context.Context, string, string) (net.Conn, error)) *http.Client {
	c := &http.Client{
		Timeout:       12 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return errWeb },
	}
	if dial != nil {
		t := http.DefaultTransport.(*http.Transport).Clone()
		t.Proxy = nil
		t.DialContext = dial
		c.Transport = t
	}
	return c
}

// buildSearchBackend constructs a SearchBackend for an external search provider, or nil
// for "off", "auto", "openrouter", or unconfigured providers.
func buildSearchBackend(kind, endpoint, key string, client *http.Client) SearchBackend {
	if client == nil {
		client = newSearchClient(nil)
	}
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "brave":
		if strings.TrimSpace(key) == "" {
			return nil
		}
		return &braveBackend{client: client, endpoint: "https://api.search.brave.com/res/v1/web/search", key: strings.TrimSpace(key)}
	case "searxng":
		if strings.TrimSpace(endpoint) == "" {
			return nil
		}
		return &searxngBackend{client: client, endpoint: strings.TrimSpace(endpoint)}
	case "tavily":
		if strings.TrimSpace(key) == "" {
			return nil
		}
		return &tavilyBackend{client: client, endpoint: "https://api.tavily.com/search", key: strings.TrimSpace(key)}
	case "exa":
		if strings.TrimSpace(key) == "" {
			return nil
		}
		return &exaBackend{client: client, endpoint: "https://api.exa.ai/search", key: strings.TrimSpace(key)}
	default:
		return nil
	}
}

type braveBackend struct {
	client   *http.Client
	endpoint string
	key      string
}

func (b *braveBackend) Search(ctx context.Context, in WebSearch) ([]WebResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, b.endpoint, nil)
	if err != nil {
		return nil, err
	}
	q := req.URL.Query()
	q.Set("q", in.Query)
	q.Set("count", strconv.Itoa(ResultsPerPage))
	q.Set("text_decorations", "false")
	if in.Page > 1 {
		q.Set("offset", strconv.Itoa(in.Page-1))
	}
	if in.Since != "" {
		q.Set("freshness", "p"+in.Since[:1])
	}
	req.URL.RawQuery = q.Encode()
	req.Header.Set("X-Subscription-Token", b.key)
	req.Header.Set("Accept", "application/json")
	return doJSONSearch(b.client, req, "Brave")
}

type searxngBackend struct {
	client   *http.Client
	endpoint string
}

func (s *searxngBackend) Search(ctx context.Context, in WebSearch) ([]WebResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.endpoint, nil)
	if err != nil {
		return nil, err
	}
	q := req.URL.Query()
	q.Set("q", in.Query)
	q.Set("format", "json")
	if in.Page > 1 {
		q.Set("pageno", strconv.Itoa(in.Page))
	}
	if in.Since != "" {
		q.Set("time_range", in.Since)
	}
	req.URL.RawQuery = q.Encode()
	req.Header.Set("Accept", "application/json")
	return doJSONSearch(s.client, req, "SearXNG")
}

func doJSONSearch(client *http.Client, req *http.Request, service string) ([]WebResult, error) {
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	type item struct {
		Title       string `json:"title"`
		URL         string `json:"url"`
		Content     string `json:"content"`
		Description string `json:"description"`
		Published   string `json:"publishedDate"`
		Age         string `json:"page_age"`
	}
	var data struct {
		Results []item `json:"results"`
		Web     struct {
			Results []item `json:"results"`
		} `json:"web"`
	}
	if res.StatusCode != http.StatusOK || readJSON(io.LimitReader(res.Body, 2<<20), &data) != nil {
		return nil, noResults(service, res)
	}
	results := []WebResult{}
	for _, it := range append(data.Results, data.Web.Results...) {
		date, _, _ := strings.Cut(it.Published+it.Age, "T")
		if r, ok := NewWebResult(it.Title, it.URL, it.Description+it.Content, date); ok && len(results) < ResultsPerPage {
			results = append(results, r)
		}
	}
	return results, nil
}

// noResults says what a service answered instead, for the test in Settings.
func noResults(service string, res *http.Response) error {
	if res.StatusCode == http.StatusOK {
		return fmt.Errorf("%s answered without results that Folio can read", service)
	}
	return fmt.Errorf("%s answered with %d", service, res.StatusCode)
}

type tavilyBackend struct {
	client   *http.Client
	endpoint string
	key      string
}

func (t *tavilyBackend) Search(ctx context.Context, in WebSearch) ([]WebResult, error) {
	want := min(max(in.Page, 1)*ResultsPerPage, 20)
	payload := struct {
		Query      string `json:"query"`
		MaxResults int    `json:"max_results"`
		TimeRange  string `json:"time_range,omitempty"`
		Depth      string `json:"search_depth"`
	}{
		Query:      in.Query,
		MaxResults: want,
		TimeRange:  in.Since,
		Depth:      "basic",
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, t.endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+t.key)
	req.Header.Set("Accept", "application/json")
	res, err := t.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var data struct {
		Results []struct {
			Title         string `json:"title"`
			URL           string `json:"url"`
			Content       string `json:"content"`
			PublishedDate string `json:"published_date"`
		} `json:"results"`
	}
	if res.StatusCode != http.StatusOK || readJSON(io.LimitReader(res.Body, 2<<20), &data) != nil {
		return nil, noResults("Tavily", res)
	}
	all := make([]WebResult, 0, len(data.Results))
	for _, it := range data.Results {
		date, _, _ := strings.Cut(it.PublishedDate, "T")
		if r, ok := NewWebResult(it.Title, it.URL, it.Content, date); ok {
			all = append(all, r)
		}
	}
	return slicePage(all, in.Page), nil
}

type exaBackend struct {
	client   *http.Client
	endpoint string
	key      string
}

func (e *exaBackend) Search(ctx context.Context, in WebSearch) ([]WebResult, error) {
	want := min(max(in.Page, 1)*ResultsPerPage, 25)
	type highlights struct {
		NumSentences     int `json:"numSentences"`
		HighlightsPerURL int `json:"highlightsPerUrl"`
	}
	type contents struct {
		Highlights highlights `json:"highlights"`
	}
	payload := struct {
		Query              string   `json:"query"`
		NumResults         int      `json:"numResults"`
		Type               string   `json:"type"`
		StartPublishedDate string   `json:"startPublishedDate,omitempty"`
		Contents           contents `json:"contents"`
	}{
		Query:      in.Query,
		NumResults: want,
		Type:       "auto",
		Contents:   contents{Highlights: highlights{NumSentences: 3, HighlightsPerURL: 1}},
	}
	if from := in.Start(time.Now().UTC()); !from.IsZero() {
		payload.StartPublishedDate = from.UTC().Format(time.RFC3339)
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", e.key)
	req.Header.Set("Accept", "application/json")
	res, err := e.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var data struct {
		Results []struct {
			Title         string   `json:"title"`
			URL           string   `json:"url"`
			PublishedDate string   `json:"publishedDate"`
			Highlights    []string `json:"highlights"`
			Text          string   `json:"text"`
		} `json:"results"`
	}
	if res.StatusCode != http.StatusOK || readJSON(io.LimitReader(res.Body, 2<<20), &data) != nil {
		return nil, noResults("Exa", res)
	}
	all := make([]WebResult, 0, len(data.Results))
	for _, it := range data.Results {
		excerpt := strings.Join(it.Highlights, " ")
		if excerpt == "" {
			excerpt = it.Text
		}
		date, _, _ := strings.Cut(it.PublishedDate, "T")
		if r, ok := NewWebResult(it.Title, it.URL, excerpt, date); ok {
			all = append(all, r)
		}
	}
	return slicePage(all, in.Page), nil
}

func slicePage(all []WebResult, page int) []WebResult {
	if page <= 1 {
		if len(all) > ResultsPerPage {
			return all[:ResultsPerPage]
		}
		return all
	}
	skip := min((page-1)*ResultsPerPage, len(all))
	end := min(skip+ResultsPerPage, len(all))
	out := make([]WebResult, end-skip)
	copy(out, all[skip:end])
	return out
}

// TestSearchBackend runs one cheap test search against an external backend configuration.
func TestSearchBackend(ctx context.Context, cfg DynamicSearchConfig) ([]WebResult, error) {
	backend := buildSearchBackend(cfg.Backend, cfg.URL, cfg.Key, newSearchClient(cfg.DialContext))
	if backend == nil {
		return nil, fmt.Errorf("search provider %q is not configured", cfg.Backend)
	}
	return backend.Search(ctx, WebSearch{Query: "Folio markdown notes", Page: 1})
}
