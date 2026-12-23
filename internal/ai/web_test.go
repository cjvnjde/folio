package ai

import (
	"bytes"
	"encoding/json/v2"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
)

func TestWebToolsAndOutboundBoundaries(t *testing.T) {
	for _, ip := range []string{"127.0.0.1", "10.0.0.2", "::1", "100.64.0.1", "169.254.169.254", "fd00::1", "::ffff:192.168.0.1", "64:ff9b::a00:1", "224.1.1.1", "2001:db8::1"} {
		if publicIP(netip.MustParseAddr(ip)) {
			t.Error(ip)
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
	a := newWebAccess(Settings{})
	a.endpoint = server.URL
	a.key = "never send to custom server"
	result, err := a.find(t.Context(), "test + term")
	b, _ := json.Marshal(result)
	if err != nil || !bytes.Contains(b, []byte("example.org")) || bytes.Contains(b, []byte("/tmp")) {
		t.Fatalf("%s %v", b, err)
	}
	if _, err = a.open(t.Context(), "http://127.0.0.1"); err == nil {
		t.Error("allowed loopback")
	}
	if got := pageText([]byte("<html><style>x</style><h1>Headline</h1><script>no</script><p>A &amp; B</p></html>")); strings.TrimSpace(got) != "Headline\nA & B" {
		t.Error(got)
	}
}

func TestPagesInAnyEncoding(t *testing.T) {
	const cyrillic, japanese = "\xcf\xf0\xe8\xe2\xb3\xf2, \xf1\xe2\xb3\xf2", "\x1b$B$3$s$K$A$O\x1b(B"
	late := strings.Repeat("plain ", 300)
	a := newWebAccess(Settings{})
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
		page, err := a.open(t.Context(), "https://source.example/")
		data, _ := json.Marshal(page)
		if err != nil || !strings.Contains(string(data), tc.want) || strings.Contains(string(data), "�") {
			t.Errorf("%s %.40q: %.80s %v", tc.contentType, tc.body, data, err)
		}
	}
}

func TestPageTextSkipsNestedDrawings(t *testing.T) {
	got := pageText([]byte("<svg><svg></svg><text>icon</text></svg><template><template>a</template>b</template><p>body</p>"))
	if strings.TrimSpace(got) != "body" {
		t.Error(got)
	}
}

func TestProviderResearchUsesSearchAndPageText(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch len(in.Messages) {
		case 2:
			sendTool(w, "find", "web_search", `{"query":"example news"}`)
		case 4:
			if !strings.Contains(in.Messages[3].Content, "https://source.example/story") {
				t.Error("search result missing")
			}
			sendTool(w, "open", "open_url", `{"url":"https://source.example/story"}`)
		case 6:
			if !strings.Contains(in.Messages[5].Content, "source text") || strings.Contains(in.Messages[5].Content, "script text") {
				t.Error("unexpected web result")
			}
			sendChunks(w, "[Story](https://source.example/story)")
		default:
			t.Error("unexpected round")
		}
	})
	s.web.endpoint = ""
	s.web.key = "mock"
	s.web.search.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "api.search.brave.com" || r.URL.Query().Get("q") != "example news" || r.Header.Get("X-Subscription-Token") != "mock" {
			t.Error("search API configuration")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"web":{"results":[{"title":"Story","url":"https://source.example/story","description":"news"}]}}`)), Request: r}, nil
	})
	s.web.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "source.example" || r.Header.Get("X-Subscription-Token") != "" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("unexpected headers")
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html; charset=utf-8"}}, Body: io.NopCloser(strings.NewReader("<h1>source text</h1><script>script text</script>")), Request: r}, nil
	})
	_, done := runEvents(t, mux, snapshot("research", "one two"))
	if done.Error != "" || done.Reply != "[Story](https://source.example/story)" {
		t.Fatal(done)
	}
}

func TestRedirectsStayPublic(t *testing.T) {
	a := newWebAccess(Settings{})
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
	page, err := a.open(t.Context(), "https://source.example/moved")
	if data, _ := json.Marshal(page); err != nil || !strings.Contains(string(data), `"https://other.example/page"`) {
		t.Errorf("the source is not the page that was read: %s %v", data, err)
	}
	for path, want := range map[string]int{"/port": 1, "/file": 1, "/login": 1, "/loop": 5} {
		visited = nil
		if _, err := a.open(t.Context(), "https://source.example"+path); err == nil || len(visited) != want {
			t.Errorf("%s: %v after %q", path, err, visited)
		}
	}
}
