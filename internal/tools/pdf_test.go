package tools

import (
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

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

func TestOnlyPDFsHavePages(t *testing.T) {
	a := site("text/html", "<p>"+strings.Repeat("text ", 200))
	c := &Call{Context: t.Context(), Web: a}
	for _, in := range []pdfArgs{{Page: 1}, {Show: []int{1}}} {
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
		for _, name := range []string{"offset", "page", "show"} {
			if schema.Properties[name] == nil || slices.Contains(schema.Required, name) {
				t.Errorf("%s has no %s", tool.Name, name)
			}
		}
	}
}
