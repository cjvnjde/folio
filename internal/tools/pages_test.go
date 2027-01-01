package tools

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"runtime"
	"strings"
	"testing"
	"time"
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

// Each level of links in links took a round over all of the text.
func TestAQuoteIsCheckedSoonInLinksInLinks(t *testing.T) {
	page := strings.Repeat("[", 8000) + "words" + strings.Repeat("](b)", 8000) + " of [![a picture](p.png)](https://a.example)"
	found := make(chan bool)
	go func() { found <- Says(page, "of a picture") }()
	select {
	case ok := <-found:
		if !ok {
			t.Error("the quote is missing")
		}
	case <-time.After(3 * time.Second):
		t.Error("it takes too long")
	}
}

// What a model leaves out when it copies words from a page or a note.
func TestAQuoteLeavesOutWhatIsNoWord(t *testing.T) {
	for text, quote := range map[string]string{
		"See the [Report [PDF]](https://a.example/r.pdf) of 2020.": "See the Report [PDF] of 2020",
		"in cells [[1]](https://a.example/x#ref1) and tissue":      "in cells and tissue",
		"| one<br>two | three |":                                   "one two three",
	} {
		if !Says(text, quote) {
			t.Errorf("%q is missing in %q", quote, text)
		}
	}
	page := readAs(t, `<p>in cells<sup><a href="#r1">1</a>,<a href="#r2">2</a></sup> and tissue of 10 m<sup>2</sup> with 10<sup>−8</sup> in 2019<sup><a href="#r1">1</a></sup></p>`)
	if page != "in cells[1,2] and tissue of 10 m2 with 10^−8 in 2019[1]" || !Says(page, "in cells and tissue") {
		t.Errorf("%q", page)
	}
}

func readAs(t *testing.T, body string) string {
	t.Helper()
	at, _ := url.Parse("https://a.example/")
	page, err := readPage([]byte(body), at)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(page.text)
}

func TestALinkAroundTheNumberOfASource(t *testing.T) {
	page := readAs(t, `<p>in 2019<a href="#r1"><sup>1</sup></a> of 48<a href="#r2"><sup>th</sup></a>, see <a href="#c2">2</a></p>`)
	if want := "in 2019[1] of 48th, see 2"; page != want {
		t.Errorf("got %q, want %q", page, want)
	}
}

func TestFormulasAndCellsOfAPage(t *testing.T) {
	const ml = `<mrow><mi>W</mi><mo>=</mo><mfrac><mrow><msup><mi>h</mi><mn>2</mn></msup><mo>+</mo><msub><mi>l</mi><mrow><mi>i</mi><mi>j</mi></mrow></msub></mrow><mn>8</mn></mfrac></mrow>`
	for body, want := range map[string]string{
		`<p>a window of <math alttext="W"><semantics>` + ml + `<annotation encoding="application/x-tex">W=4096</annotation></semantics></math> tokens</p>`: "a window of $W=4096$ tokens",
		`<p>a window of <math alttext="W=4">` + ml + `</math> tokens</p>`:                                                                                  "a window of $W=4$ tokens",
		`<p>a window of <math>` + ml + `</math> tokens</p>`:                                                                                                "a window of W=(h^2+l_{ij})/8 tokens",
		`<p>of 2<math><mfenced><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow></mfenced></math></p>`:                                                           "of 2(a+b)",
		`<p>in <math><mfenced open="[" close=")" separators=";"><mn>0</mn><mn>1</mn></mfenced></math></p>`:                                                 "in [0;1)",
		`<p>so <math><mfenced open="{" close=""><mi>x</mi><mi>y</mi><mi>z</mi></mfenced></math></p>`:                                                       "so {x,y,z",
		`<p>of <math><mmultiscripts><mi>C</mi><mprescripts/><mn>6</mn><mn>14</mn></mmultiscripts></math></p>`:                                              "of _6^{14}C",
		`<p>of <math><mmultiscripts><mi>T</mi><mi>a</mi><none/><none/><mi>b</mi></mmultiscripts></math></p>`:                                               "of T_a^b",
		`<table><tr><th>Method</th><th>MRR</th></tr><tr><td>BM25</td><td>0.184</td></tr><tr><td>SPLADE<br>(ours)</td><td>0.322</td></tr></table>`:          "| Method | MRR |\n|---|---|\n| BM25 | 0.184 |\n| SPLADE  <br />(ours) | 0.322 |",
	} {
		if got := strings.ReplaceAll(readAs(t, body), `\_`, "_"); got != want {
			t.Errorf("got  %q\nwant %q", got, want)
		}
	}
}

// A page of a few bytes can say that it has a table with billions of cells, or quotes
// in quotes in quotes. Its text is still worth reading.
func TestAPageIsNotMoreThanItsText(t *testing.T) {
	for name, tc := range map[string]struct{ body, want string }{
		"a wide cell":    {`<table><tr><th>a</th><td colspan="30000">b</td></tr><tr><td>c</td><td>d</td></tr></table>`, "a\n\nb\n\nc\n\nd"},
		"a high cell":    {`<table><tr><td rowspan="700" colspan="700">a</td><td>b</td></tr></table>`, "a\n\nb"},
		"rows by cells":  {`<table><tr>` + strings.Repeat("<td>a", 900) + strings.Repeat("<tr><td>b", 900) + `</table>`, ""},
		"many tables":    {strings.Repeat(`<table><tr><td rowspan="300" colspan="300">a</td><td>b</td></tr></table>`, 40), ""},
		"nested quotes":  {strings.Repeat("<blockquote>", 300) + strings.Repeat("<p>a", 300), ""},
		"nested lists":   {strings.Repeat("<ul><li>", 200) + strings.Repeat("<li>a", 300), ""},
		"a normal table": {`<table><tr><th colspan="2">a</th></tr><tr><td>b</td><td>c</td></tr></table>`, "| a |  |\n|---|---|\n| b | c |"},
	} {
		got := readAs(t, tc.body)
		if tc.want != "" && got != tc.want {
			t.Errorf("%s: got %.200q, want %q", name, got, tc.want)
		}
		if len(got) > 1<<20 {
			t.Errorf("%s: %d bytes of text from %d", name, len(got), len(tc.body))
		}
		if !strings.Contains(got, "a") {
			t.Errorf("%s: the text is gone", name)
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

// The parser repeats each <b> that is still open in every paragraph after it.
func TestAPageThatGrowsInTheParserIsRefused(t *testing.T) {
	at, _ := url.Parse("https://a.example/")
	var open, closed strings.Builder
	for i := range 400 {
		fmt.Fprintf(&open, "<b id=%d>", i)
		fmt.Fprintf(&closed, `<b id="%d"/>`, i) // No tag of HTML closes itself.
	}
	paragraphs := strings.Repeat("<p>word", 10_000)
	for _, body := range []string{open.String() + paragraphs, "<p>" + closed.String() + paragraphs, strings.Repeat("<p>", 1_300_000)} {
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		_, err := readPage([]byte(body), at)
		runtime.ReadMemStats(&after)
		if used := (after.TotalAlloc - before.TotalAlloc) >> 20; err == nil || used > 50 {
			t.Errorf("read %.20s with %d MB: %v", body, used, err)
		}
	}
	// Tags that are left open by mistake are common, and links often have blocks in them.
	for _, body := range []string{"<b><i>" + paragraphs, strings.Repeat(`<a href="/x"><div>word</div>`, 10_000)} {
		if page, err := readPage([]byte(body), at); err != nil || !strings.Contains(page.text, "word") {
			t.Errorf("%.20s: %v", body, err)
		}
	}
}
