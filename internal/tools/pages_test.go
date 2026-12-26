package tools

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestAQuoteIsOnThePage(t *testing.T) {
	const page = "# Results\n\nOur *best* model — [SPLADE](https://a.example/s_(x) \"T\") — is “very” effective [12, 14] and\nefficient: 0.322 MRR@10 (Table&nbsp;1), i.e. 95.5% of all.\n\n| Model | MRR | R@1000 |\n|---|---|---|\n| SPLADE-ℓ1 | 0.322 | 0.954 |\n\nIt ends well."
	for quote, want := range map[string]bool{
		"Our best model - SPLADE - is \"very\" effective and efficient": true,
		"is 'very' effective [12, 14] and efficient":                    true,
		"SPLADE-ℓ1 | 0.322 | 0.954":                                     true,
		"SPLADE-l1 0.322 0.954":                                         true,
		"best model … efficient: 0.322 MRR@10":                          true,
		"efficient: 0.322 MRR@10 [...] best model":                      false,
		"(Table 1), i.e. 95.5% of all":                                  true,
		"955% of all":                                                   false,
		"0322 MRR":                                                      false,
		"is not very effective":                                         false,
		"…":                                                             false,
		"":                                                              false,
	} {
		if Says(page, quote) != want {
			t.Errorf("%q: %v", quote, !want)
		}
	}
}

func TestPagesAreKept(t *testing.T) {
	version, asked := "one", 0
	a := NewWebAccess(WebConfig{})
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		asked++
		res := &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html"}}, Request: r}
		switch r.URL.Path {
		case "/closed":
			res.StatusCode = 403
			res.Body = http.NoBody
		default:
			res.Body = io.NopCloser(strings.NewReader("<title>Page</title><p>" + strings.Repeat(version+" and more. ", 3000)))
		}
		return res, nil
	})
	first, err := openPage(t, a, "https://a.example/", 0)
	if err != nil {
		t.Fatal(err)
	}
	version = "two"
	// The next part belongs to the text that the model has, and so does a quote.
	second, err := openPage(t, a, "https://a.example/", first["nextOffset"].(int))
	if err != nil || !strings.Contains(second["text"].(string), "one and") || asked != 1 {
		t.Errorf("asked %d times: %.40s %v", asked, second["text"], err)
	}
	if got, err := a.Quoted(t.Context(), "https://a.example/#part", "one and more"); got.Title != "Page" || !got.Found || err != nil || asked != 1 {
		t.Error(got, err)
	}
	if got, err := a.Quoted(t.Context(), "https://a.example/", "two and more"); got.Found || err != nil {
		t.Error(got, err)
	}
	// From the start, it is the page of now.
	if again, _ := openPage(t, a, "https://a.example/", 0); !strings.Contains(again["text"].(string), "two and") {
		t.Error("an old page")
	}
	// A page that nobody read is read for the quote.
	if got, err := a.Quoted(t.Context(), "https://a.example/new", "two and more"); !got.Found || err != nil {
		t.Error(got, err)
	}
	a.remember([]WebResult{{Title: "Closed", URL: "https://a.example/closed", Content: "Only the excerpt"}})
	if got, err := a.Quoted(t.Context(), "https://a.example/closed", "the excerpt"); got.Title != "Closed" || !got.Found || err != nil {
		t.Error(got, err)
	}
	if got, err := a.Quoted(t.Context(), "https://a.example/closed", "something else"); got.Title != "Closed" || err == nil {
		t.Error(got, err)
	}
}

func TestTheShelfHasAnEnd(t *testing.T) {
	var s shelf
	long := strings.Repeat("a", shelfBytes/4)
	for _, name := range []string{"1", "2", "3", "2", "4", "5"} {
		s.put(name, func(one *source) { one.text = long })
	}
	for name, want := range map[string]bool{"1": false, "2": true, "3": true, "4": true, "5": true} {
		if _, ok := s.get(name); ok != want {
			t.Errorf("%s: %v", name, ok)
		}
	}
	if s.size != shelfBytes || len(s.order) != 4 || len(s.pages) != 4 {
		t.Error(s.size, s.order)
	}
}

func TestIconOfASite(t *testing.T) {
	const png = "\x89PNG\x0D\x0A\x1A\x0A icon"
	a := NewWebAccess(WebConfig{})
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		body := "<svg onload='no()'>"
		switch r.URL.Path {
		case "/page":
			body = `<link rel="icon" type="image/svg+xml" href="/a.svg"><link rel="shortcut icon" href="/small.png"><p>Text`
		case "/small.png":
			body = png
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html"}}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})
	if _, err := a.Icon(context.Background(), "https://a.example/page"); err == nil {
		t.Error("took a drawing that can run scripts")
	}
	if _, err := openPage(t, a, "https://a.example/page", 0); err != nil {
		t.Fatal(err)
	}
	if icon, err := a.Icon(context.Background(), "https://a.example/page"); string(icon) != png || err != nil {
		t.Errorf("%q %v", icon, err)
	}
}

func TestSearchOfTheCaller(t *testing.T) {
	a := NewWebAccess(WebConfig{SearchURL: NoSearch, SearchKey: "key"})
	if a.SearchEnabled() {
		t.Error("the search is not off")
	}
	a.SearchElsewhere()
	c := &Call{Context: t.Context(), Web: a, Search: func(_ context.Context, in WebSearch) ([]WebResult, error) {
		if in != (WebSearch{"films", "week", 1}) {
			t.Errorf("%+v", in)
		}
		return []WebResult{{Title: "T", URL: "https://a.example/", Content: "Words of the page"}}, nil
	}}
	out, err := webSearch.Run(c, []byte(`{"query":"films","since":"week"}`))
	if err != nil || len(out["results"].([]WebResult)) != 1 {
		t.Error(out, err)
	}
	if page, _ := a.shelf.get("https://a.example/"); !Says(page.found, "words of the page") {
		t.Error("forgot the excerpt")
	}
}
