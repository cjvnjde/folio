package document_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"folio/internal/document"
	"folio/internal/document/doctest"
)

func epubText(t *testing.T, chapters ...string) string {
	t.Helper()
	doc, err := document.NewReader().Read(t.Context(), "book.epub", doctest.EPUB("Book", chapters...))
	if err != nil {
		t.Fatal(err)
	}
	text, _ := doc.Joined()
	return text
}

// XHTML closes any empty element with a slash, and HTML knows this only for a few.
func TestEmptyElementsOfABookEnd(t *testing.T) {
	const page = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head>%s</head><body><h1>%s</h1><p>Text of it.%s</p><p>The end.</p></body></html>`
	got := epubText(t,
		fmt.Sprintf(page, `<title/>`, "One", ``),
		fmt.Sprintf(page, `<title>T</title><script type="text/javascript" src="a>b.js"/>`, "Two", `<br/><a id="p2"/><b/> More.`),
		fmt.Sprintf(page, `<title>T</title><style
			type='text/css' />`, "Three", `<!-- <title/> --><textarea/>`),
	)
	want := "[Chapter 1]\n# One\n\nText of it.\n\nThe end.\n\n[Chapter 2]\n# Two\n\nText of it.\nMore.\n\nThe end.\n\n[Chapter 3]\n# Three\n\nText of it.\n\nThe end."
	if got != want {
		t.Errorf("got %q\nwant %q", got, want)
	}
}

func TestADamagedChapterKeepsItsPlace(t *testing.T) {
	deep := `<body>` + strings.Repeat("<div>", 1000) + `lost</body>`
	got := epubText(t, `<body><p>First.</p></body>`, deep, `<body><p>Third.</p></body>`)
	if want := "[Chapter 1]\nFirst.\n\n[Chapter 2]\n(This chapter is damaged, so it can't be read.)\n\n[Chapter 3]\nThird."; got != want {
		t.Errorf("got %q\nwant %q", got, want)
	}
	if _, err := document.NewReader().Read(t.Context(), "book.epub", doctest.EPUB("Book", deep)); !errors.Is(err, document.ErrBroken) {
		t.Error(err)
	}
}
