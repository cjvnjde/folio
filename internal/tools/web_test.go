package tools

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
)

func TestWebToolsAndOutboundBoundaries(t *testing.T) {
	for _, address := range []string{"127.0.0.1:80", "10.0.0.2:443", "[::1]:80", "[::ffff:192.168.0.1]:443", "169.254.169.254:80", "1.1.1.1:8080", "1.1.1.1"} {
		if _, err := dialPublic(t.Context(), "tcp", address); err != errWeb {
			t.Error(address, err)
		}
	}
	for _, raw := range []string{"file:///etc/hosts", "https://user@site.test/", "https://example.com:8080"} {
		u, _ := url.Parse(raw)
		if webURL(u) {
			t.Error(raw)
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("q") != "test + term" || r.URL.Query().Get("format") != "json" || r.Header.Get("X-Subscription-Token") != "" {
			t.Error("wrong search request")
		}
		w.Write([]byte(`{"results":[{"title":"Result","url":"https://example.org/","content":"text"},{"url":"file:///tmp"}]}`))
	}))
	defer server.Close()
	a := NewWebAccess(WebConfig{})
	a.endpoint = server.URL
	a.key = "never send to custom server"
	result, err := a.find(t.Context(), WebSearch{Query: "test + term"})
	b, _ := json.Marshal(result)
	if err != nil || !bytes.Contains(b, []byte("example.org")) || bytes.Contains(b, []byte("/tmp")) {
		t.Fatalf("%s %v", b, err)
	}
	if _, err = openPage(t, a, "http://127.0.0.1", 0); err == nil {
		t.Error("allowed loopback")
	}
	for _, address := range []string{"example.org/page", "https://example.org:8443/", ""} {
		if _, err := openPage(t, a, address, 0); err == nil || !strings.Contains(err.Error(), "starting with https://") {
			t.Errorf("%q: %v", address, err)
		}
	}
}

// openPage opens an address as the assistant does.
func openPage(t *testing.T, a *WebAccess, address string, offset int) (Fields, error) {
	t.Helper()
	fields, _, err := openMedia(t, a, address, offset)
	return fields, err
}

func openMedia(t *testing.T, a *WebAccess, address string, offset int) (Fields, []Media, error) {
	t.Helper()
	c := &Call{Context: t.Context(), Web: a, Limits: Limits{Picture: 1 << 20}}
	fields, err := a.open(c, openArgs{URL: address, Offset: offset})
	return fields, c.Media, err
}

// site answers every request with the same page.
func site(contentType, body string) *WebAccess {
	a := NewWebAccess(WebConfig{})
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {contentType}}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})
	return a
}

func TestSearchAsksForMoreAndNewerPages(t *testing.T) {
	var asked []url.Values
	answer := func(r *http.Request) (*http.Response, error) {
		asked = append(asked, r.URL.Query())
		var list []string
		for range 12 {
			list = append(list, `{"title":"T","url":"https://example.org/","description":"D","page_age":"2026-12-01T10:00:00"}`)
		}
		body := `{"web":{"results":[` + strings.Join(list, ",") + `]}}`
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	}
	in := WebSearch{Query: "slow films", Since: "month", Page: 3}
	for _, tc := range []struct {
		endpoint string
		want     url.Values
	}{
		{"", url.Values{"q": {"slow films"}, "count": {"10"}, "text_decorations": {"false"}, "offset": {"2"}, "freshness": {"pm"}}},
		{"https://search.example/", url.Values{"q": {"slow films"}, "format": {"json"}, "pageno": {"3"}, "time_range": {"month"}}},
	} {
		a := NewWebAccess(WebConfig{SearchURL: tc.endpoint, SearchKey: "key"})
		a.search.Transport = mockTransport(answer)
		results, err := a.find(t.Context(), in)
		if err != nil || len(results) != 10 || results[0] != (WebResult{"T", "https://example.org/", "D", "2026-12-01"}) {
			t.Errorf("%q: %+v %v", tc.endpoint, results, err)
		}
		if got := asked[len(asked)-1]; !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%q: asked %v", tc.endpoint, got)
		}
	}
}

func TestPageKeepsLinksPicturesAndTables(t *testing.T) {
	page, err := openPage(t, site("text/html", `<!doctype html><html><head><title>Slow  films</title><meta property="og:image" content="/poster.jpg">
<meta property="article:published_time" content="2026-05-04"></head><body>
<nav><a href="/menu">Menu</a></nav><header>Log in</header>
<form><h1>Ten films &amp; more</h1>
<p>Start with <a href="/film/1" title="A film">Stalker</a> by <a href="#note">note 1</a>.<button>Share</button></p>
<h2><button>Is it long?</button></h2>
<img src="data:image/gif;base64,R0" data-src="stalker.jpg" alt="The zone"><img src="data:image/gif;base64,R0">
<table><tr><th>Film</th><th>Year</th></tr><tr><td>Stalker</td><td>1979</td></tr></table>
<p hidden>Subscribe</p><svg><title>Icon</title></svg><script>no()</script></form>
<footer>Imprint</footer></body></html>`), "https://films.example/lists/slow", 0)
	want := Fields{"url": "https://films.example/lists/slow", "title": "Slow films", "date": "2026-05-04", "picture": "https://films.example/poster.jpg", "truncated": false, "text": `# Ten films & more

Start with [Stalker](https://films.example/film/1) by note 1.

## Is it long?

![The zone](https://films.example/lists/stalker.jpg)

| Film | Year |
|---|---|
| Stalker | 1979 |`}
	if err != nil || !reflect.DeepEqual(page, want) {
		t.Errorf("%v\n%v", err, page)
	}
}

func TestPageIsItsMainPart(t *testing.T) {
	around := `<div>Our other sites</div>`
	long := strings.Repeat("A sentence of the text. ", 40)
	for _, tc := range []struct{ body, want, not string }{
		{around + `<main><p>` + long + `</main>`, "A sentence", "other sites"},
		{around + `<div role="main"><p>` + long + `</div>`, "A sentence", "other sites"},
		// The menus of a wiki have only classes.
		{`<main><div class="vector-dropdown mw-portlet"><a href="/de">Deutsch</a></div><h2>History</h2><span class="mw-editsection">[edit]</span><p>` + long + `</main>`, "## History\n\nA sentence", "Deutsch"},
		{`<main><div role="navigation">Deutsch</div><p>` + long + `</main>`, "A sentence", "Deutsch"},
		// A frame for a script, with the text beside it.
		{`<main>Loading</main><div>` + long + `</div>`, "A sentence", "\x00"},
		{`<head><meta name="description" content="What it is about"></head><div id="app"></div>`, "What it is about", "\x00"},
	} {
		page, err := openPage(t, site("text/html", tc.body), "https://a.example/", 0)
		text, _ := page["text"].(string)
		if err != nil || !strings.Contains(text, tc.want) || strings.Contains(text, tc.not) {
			t.Errorf("%.60s: %q %v", tc.body, text, err)
		}
	}
	if _, err := openPage(t, site("text/html", `<div id="app"></div>`), "https://a.example/", 0); err == nil || !strings.Contains(err.Error(), "JavaScript") {
		t.Error(err)
	}
}

// A text that a service cut in the middle of an emoji is no reason to lose all results.
func TestASearchWithABrokenCharacter(t *testing.T) {
	a := site("application/json", `{"results":[{"title":"Films \ud83c","url":"https://a.example/","content":"Slow `+"\xf0\x9f"+`"},{"title":"More","url":"https://b.example/"}]}`)
	a.search.Transport, a.endpoint = a.pages.Transport, "https://search.example/"
	results, err := a.find(t.Context(), WebSearch{Query: "films"})
	if err != nil || len(results) != 2 || results[0].Title != "Films \ufffd" || !strings.HasPrefix(results[0].Content, "Slow \ufffd") {
		t.Errorf("%+v %v", results, err)
	}
	c, _ := index(t, func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"meta":{"count":2},"results":[%s,%s]}`, strings.Replace(hyde, "Precise", `Precise \ud83c`, 1), bare2)
	})
	if out, err := searchPapers.Run(c, []byte(`{"query":"dense retrieval"}`)); err != nil || len(out["results"].([]Paper)) != 2 {
		t.Errorf("%v %v", out, err)
	}
}

// Many sites give a meta element both names, so that each reader finds its own.
func TestWhatAPageSaysAboutItself(t *testing.T) {
	for _, head := range []string{
		`<meta property="og:image" content="/a.png"><meta property="og:description" content="On films"><meta property="article:published_time" content="2026-05-04">`,
		`<meta name="image" property="og:image" content="/a.png"><meta name="description" property="og:description" content="On films"><meta name="date" property="article:published_time" content="2026-05-04">`,
		`<meta name="og:image" property="image" content="/a.png"><meta name="description" property="description" content="On films"><meta name="article:published_time" content="2026-05-04">`,
	} {
		page, err := openPage(t, site("text/html", `<head>`+head+`</head>`), "https://a.example/", 0)
		if err != nil || page["picture"] != "https://a.example/a.png" || page["text"] != "On films" || page["date"] != "2026-05-04" {
			t.Errorf("%s\n%v %v", head, page, err)
		}
	}
}

func TestLongPageIsReadInParts(t *testing.T) {
	text := strings.TrimSpace(strings.Repeat("Привіт, світ. ", 3000))
	a := site("text/plain; charset=utf-8", text)
	var got strings.Builder
	parts := 0
	for at, more := 0, true; more; parts++ {
		page, err := openPage(t, a, "https://a.example/", at)
		if err != nil {
			t.Fatal(err)
		}
		got.WriteString(page["text"].(string))
		at, more = page["nextOffset"].(int)
		if page["truncated"] != more {
			t.Error("truncated does not say whether there is more")
		}
	}
	if got.String() != text || parts != 5 {
		t.Errorf("%d parts with %d bytes, want %d", parts, got.Len(), len(text))
	}
	for _, at := range []int{-1, 1, len(text) + 1} {
		if _, err := openPage(t, a, "https://a.example/", at); err == nil {
			t.Errorf("read from %d", at)
		}
	}
}

func TestPicturesOfTheWebAreShown(t *testing.T) {
	picture := "\x89PNG\r\n\x1a\n"
	for _, tc := range []struct{ contentType, body, address, name string }{
		{"image/png", picture, "https://a.example/poster.png?w=200", "poster.png"},
	} {
		page, media, err := openMedia(t, site(tc.contentType, tc.body), tc.address, 0)
		if err != nil || page["url"] != tc.address || len(media) != 1 || media[0].Path != tc.name || media[0].Type != tc.contentType || string(media[0].Data) != tc.body {
			t.Errorf("%s: %v %v %v", tc.address, page, media, err)
		}
	}
	for _, tc := range []struct{ contentType, body string }{
		{"image/svg+xml", "<svg></svg>"},
		{"application/zip", "PK\x03\x04"},
	} {
		if _, media, err := openMedia(t, site(tc.contentType, tc.body), "https://a.example/file", 0); err == nil || media != nil {
			t.Errorf("%s was shown", tc.contentType)
		}
	}
}

func TestSiteThatRefusesSaysHow(t *testing.T) {
	a := NewWebAccess(WebConfig{})
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("User-Agent") != "Mozilla/5.0 (compatible)" {
			t.Error("the site learned which app asks")
		}
		return &http.Response{StatusCode: 403, Header: http.Header{}, Body: http.NoBody, Request: r}, nil
	})
	if _, err := openPage(t, a, "https://a.example/", 0); err == nil || !strings.Contains(err.Error(), "403") {
		t.Error(err)
	}
}

func TestPagesInAnyEncoding(t *testing.T) {
	const cyrillic, japanese = "\xcf\xf0\xe8\xe2\xb3\xf2, \xf1\xe2\xb3\xf2", "\x1b$B$3$s$K$A$O\x1b(B"
	late := strings.Repeat("plain ", 300)
	a := NewWebAccess(WebConfig{})
	for _, tc := range []struct{ contentType, body, want string }{
		{"text/html; charset=windows-1251", "<p>" + cyrillic, "Привіт, світ"},
		{"text/html", `<meta charset="windows-1251"><p>` + cyrillic, "Привіт, світ"},
		{"text/plain; charset=windows-1251", cyrillic, "Привіт, світ"},
		{"text/html; charset=iso-2022-jp", "<p>" + japanese, "こんにちは"},
		{"text/html; charset=utf-8", "<p>Привіт", "Привіт"},
		{"text/html", "<p>" + late + "Привіт", "Привіт"},
		{"text/plain", "caf\xe9", "café"},
		{"text/plain", strings.Repeat("Привіт ", 200000), "Привіт"},
	} {
		a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {tc.contentType}}, Body: io.NopCloser(strings.NewReader(tc.body)), Request: r}, nil
		})
		page, err := openPage(t, a, "https://source.example/", 0)
		data, _ := json.Marshal(page)
		if err != nil || !strings.Contains(string(data), tc.want) || strings.Contains(string(data), "�") {
			t.Errorf("%s %.40q: %.80s %v", tc.contentType, tc.body, data, err)
		}
	}
}

func TestRedirectsStayPublic(t *testing.T) {
	a := NewWebAccess(WebConfig{})
	var visited []string
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		visited = append(visited, r.URL.String())
		if r.Header.Get("Referer") != "" {
			t.Error("a site learned where the visit came from")
		}
		res := &http.Response{StatusCode: 302, Header: http.Header{}, Body: http.NoBody, Request: r}
		switch r.URL.Path {
		case "/moved":
			res.Header.Set("Location", "https://other.example/page")
		case "/loop":
			res.Header.Set("Location", "/loop")
		case "/port":
			res.Header.Set("Location", "http://other.example:8080/")
		case "/file":
			res.Header.Set("Location", "file:///etc/hosts")
		case "/login":
			res.Header.Set("Location", "https://name:word@other.example/")
		default:
			res.StatusCode = 200
			res.Header.Set("Content-Type", "text/plain")
			res.Body = io.NopCloser(strings.NewReader("contents"))
		}
		return res, nil
	})
	page, err := openPage(t, a, "https://source.example/moved", 0)
	if data, _ := json.Marshal(page); err != nil || !strings.Contains(string(data), `"https://other.example/page"`) {
		t.Errorf("the source is not the page that was read: %s %v", data, err)
	}
	for path, want := range map[string]int{"/port": 1, "/file": 1, "/login": 1, "/loop": 5} {
		visited = nil
		if _, err := openPage(t, a, "https://source.example"+path, 0); err == nil || len(visited) != want {
			t.Errorf("%s: %v after %q", path, err, visited)
		}
	}
}

type mockTransport func(*http.Request) (*http.Response, error)

func (m mockTransport) RoundTrip(r *http.Request) (*http.Response, error) { return m(r) }

func htmlPage(r *http.Request, body string) *http.Response {
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html"}}, Body: io.NopCloser(strings.NewReader(body)), Request: r}
}

func TestAPageForPeopleIsNoSource(t *testing.T) {
	a := NewWebAccess(WebConfig{})
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		return htmlPage(r, `<title>Making sure you&#39;re not a bot!</title><main>Loading the calculation</main>`), nil
	})
	if _, err := openPage(t, a, "https://a.example/", 0); err != errOnlyBrowser {
		t.Error(err)
	}
	// So nobody can say whether a quote is there.
	if got, err := a.Quoted(t.Context(), "https://a.example/", "the calculation"); got.Found || err == nil {
		t.Error(got, err)
	}
}

func TestABrokenConnectionGetsASecondTry(t *testing.T) {
	for _, tc := range []struct {
		err   error
		tries int
	}{{io.ErrUnexpectedEOF, 2}, {errWeb, 1}, {context.DeadlineExceeded, 1}} {
		a, tries := NewWebAccess(WebConfig{}), 0
		a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			if tries++; tries == 1 {
				return nil, tc.err
			}
			return htmlPage(r, "<p>Hello"), nil
		})
		if _, err := openPage(t, a, "https://a.example/", 0); tries != tc.tries || (err == nil) != (tc.tries == 2) {
			t.Error(tc.err, tries, err)
		}
	}
}

func TestSentTextPreservesTruncatedNonASCII(t *testing.T) {
	// Pure CJK UTF-8 with no ASCII byte, truncated mid-rune at the end.
	full := "日本語の文章"
	cut := []byte(full[:len(full)-1])
	got := string(sent{body: cut, contentType: "text/plain; charset=utf-8", cut: true}.text())
	want := "日本語の文"
	if got != want {
		t.Fatalf("expected %q, got %q", want, got)
	}
}
