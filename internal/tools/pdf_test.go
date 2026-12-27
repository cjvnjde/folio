package tools

import (
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	"folio/internal/pdf"
	"folio/internal/pdf/pdftest"
)

func TestAPDFOfTheWeb(t *testing.T) {
	long := strings.Repeat("A long page. ", 3500)
	file := pdftest.File("", "The first page", "", "We reach 28.4 BLEU.", long, "The end")
	asked := 0
	a := NewWebAccess(WebConfig{PDFs: pdftest.Reader()})
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		asked++
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/octet-stream"}}, Body: io.NopCloser(strings.NewReader(string(file))), Request: r}, nil
	})
	const address = "https://a.example/get?id=1"
	a.remember([]WebResult{{Title: "A paper", URL: address}})
	c := &Call{Context: t.Context(), Web: a, PDFs: pdftest.Reader()}
	open := func(in openArgs) (Fields, error) {
		in.URL = address
		return a.open(c, in)
	}
	first, err := open(openArgs{})
	if err != nil {
		t.Fatal(err)
	}
	text := first["text"].(string)
	if !strings.HasPrefix(text, "[Page 1]\nThe first page\n\n[Page 2]\n(No text.") || first["pages"] != 5 || first["title"] != "A paper" {
		t.Errorf("%v pages of %v: %.200s", first["pages"], first["title"], text)
	}
	rest, err := open(openArgs{Offset: first["nextOffset"].(int)})
	if err != nil || rest["nextOffset"] != nil || !strings.HasSuffix(rest["text"].(string), "\n\n[Page 5]\nThe end") {
		t.Errorf("%.80s %v", rest["text"], err)
	}
	last, err := open(openArgs{pdfArgs: pdfArgs{Page: 5}})
	if err != nil || last["text"] != "[Page 5]\nThe end" || asked != 1 {
		t.Error(last, err, asked)
	}
	// Words that go on after a page still belong together.
	for quote, page := range map[string]int{"reach 28.4 BLEU": 3, "BLEU. A long page": 3, "The end": 5} {
		if got, err := a.Quoted(t.Context(), address+"#page=1", quote); !got.Found || got.Page != page || err != nil {
			t.Error(got, err)
		}
	}
	// These can be on the page without text.
	if got, err := a.Quoted(t.Context(), address, "reach 41.8 BLEU"); got.Found || err == nil {
		t.Error(got, err)
	}
	shown, err := open(openArgs{pdfArgs: pdfArgs{Show: []int{3, 1, 3}}})
	if err != nil || shown["pages"] != 5 || len(c.Media) != 2 || c.Media[0].Path != "get, page 1" || c.Media[1].Type != "image/jpeg" {
		t.Error(shown, len(c.Media), err)
	}
	for _, in := range []openArgs{
		{pdfArgs: pdfArgs{Page: 6}},
		{pdfArgs: pdfArgs{Page: -1}},
		{pdfArgs: pdfArgs{Show: []int{6}}},
		{pdfArgs: pdfArgs{Show: []int{1, 2, 3, 4, 5}}},
		{Offset: 1 << 20},
	} {
		if _, err := open(in); err == nil {
			t.Errorf("%+v is fine", in)
		}
	}
}

func TestSearchInAPDF(t *testing.T) {
	pages := []string{"Group K wears eleven sen-\nsors.", "Nothing here.", strings.Repeat("Group K again. "+strings.Repeat("Other words. ", 30), 6)}
	for range 10 {
		pages = append(pages, strings.Repeat("Filler with group K in it. "+strings.Repeat("Other words. ", 30), 4))
	}
	p := joined(pdf.Document{Pages: append(pages, "The Übergang of the sensors, eleven of them.")})
	search := func(in pdfArgs) ([]foundPlace, Fields) {
		t.Helper()
		out := Fields{}
		if err := p.search(in, out); err != nil {
			t.Fatal(err)
		}
		return out["found"].([]foundPlace), out
	}
	found, out := search(pdfArgs{Find: "group  k"})
	if len(found) < maxPlaces || found[0] != (foundPlace{1, "Group K wears eleven sen- sors."}) || found[1].Page != 3 || found[3].Page != 3 || found[4].Page != 4 || out["pages"] != 14 {
		t.Errorf("%+v", found)
	}
	next := out["nextPage"].(int)
	if last := found[len(found)-1].Page; next != last+1 {
		t.Error(next, last)
	}
	if rest, out := search(pdfArgs{Find: "group k", Page: next}); len(rest) == 0 || rest[0].Page != next || out["nextPage"] != nil {
		t.Errorf("%+v", rest)
	}
	// Words that are apart, and a letter that a Mac writes with a separate mark.
	for query, page := range map[string]int{"sensors eleven": 14, "U\u0308BERGANG": 14} {
		if found, _ := search(pdfArgs{Find: query}); len(found) != 1 || found[0].Page != page {
			t.Errorf("%s: %+v", query, found)
		}
	}
	if found, _ := search(pdfArgs{Find: "battery"}); len(found) != 0 {
		t.Errorf("%+v", found)
	}
	for _, bad := range []string{" ", strings.Repeat("a", 300)} {
		if p.search(pdfArgs{Find: bad}, Fields{}) == nil {
			t.Errorf("%.10q is fine", bad)
		}
	}
}

func TestOnlyPDFsHavePages(t *testing.T) {
	a := site("text/html", "<p>"+strings.Repeat("text ", 200))
	c := &Call{Context: t.Context(), Web: a}
	for _, in := range []pdfArgs{{Page: 1}, {Find: "text"}, {Show: []int{1}}} {
		if _, err := a.open(c, openArgs{URL: "https://a.example/", pdfArgs: in}); err == nil || !strings.Contains(err.Error(), "not a PDF") {
			t.Error(err)
		}
	}
	a = site("application/pdf", "%PDF-1.7\nnothing")
	a.pdfs = pdftest.Reader()
	if _, err := a.open(c, openArgs{URL: "https://a.example/a.pdf"}); err == nil || !strings.Contains(err.Error(), "damaged") {
		t.Error(err)
	}
}

func TestBothToolsTakeTheSameForPDFs(t *testing.T) {
	for _, tool := range []Tool{openURL, readAsset} {
		schema := tool.Schema(nil)
		for _, name := range []string{"offset", "page", "find", "show"} {
			if schema.Properties[name] == nil || slices.Contains(schema.Required, name) {
				t.Errorf("%s has no %s", tool.Name, name)
			}
		}
	}
}
