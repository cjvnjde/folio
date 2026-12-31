package document_test

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"io/fs"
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

func TestABookWithACopyProtection(t *testing.T) {
	noise := strings.Repeat("\x93\x1f\xe2 q\x07\xfc<\xb1", 400)
	for _, tc := range []struct {
		algorithm, file string
		want            error
	}{
		{"http://www.w3.org/2001/04/xmlenc#aes128-cbc", "OEBPS/text/ch2.xhtml", document.ErrLocked},
		{"http://www.w3.org/2001/04/xmlenc#aes128-cbc", "OEBPS/Fonts/a%20b.otf", nil},
		{"http://www.idpf.org/2008/embedding", "OEBPS/text/ch2.xhtml", nil},
	} {
		files := unpacked(t, doctest.EPUB("Book", `<body><p>First.</p></body>`, `<body><p>`+noise+`</p></body>`))
		files["META-INF/encryption.xml"] = `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><EncryptionMethod Algorithm="` + tc.algorithm + `"/><CipherData><CipherReference URI="` + tc.file + `"/></CipherData></EncryptedData></encryption>`
		if _, err := document.NewReader().Read(t.Context(), "book.epub", fastZip(files)); !errors.Is(err, tc.want) {
			t.Errorf("%s in %s: %v", tc.algorithm, tc.file, err)
		}
	}
}

// unpacked are the files of an archive.
func unpacked(t *testing.T, data []byte) map[string]string {
	t.Helper()
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{}
	for _, f := range archive.File {
		content, err := fs.ReadFile(archive, f.Name)
		if err != nil {
			t.Fatal(err)
		}
		files[f.Name] = string(content)
	}
	return files
}

func TestNumbersAndFormulasOfABook(t *testing.T) {
	for body, want := range map[string]string{
		`<p>in 2023<sup><a href="notes.xhtml#n3">3</a></sup>, 10<sup>9</sup> cells, H<sub>2</sub>O</p>`:                                     "in 2023[3], 10^9 cells, H2O",
		`<p>in 2023<a href="#n4"><sup>4</sup></a>, and<a epub:type="noteref" href="notes.xhtml#n5">5</a> so</p>`:                            "in 2023[4], and[5] so",
		`<p>see <a href="ch2.xhtml">2</a>, <a href="ch2.xhtml">10<sup>3</sup></a> and <a href="https://example.org">1<sup>st</sup></a></p>`: "see 2, 10^3 and [1st](https://example.org)",
		`<p>half: <math><mfrac><mi>a</mi><mn>2</mn></mfrac></math></p>`:                                                                     "half: a/2",
		`<p>also <m:math><m:mfrac><m:mi>a</m:mi><m:mn>2</m:mn></m:mfrac></m:math></p>`:                                                      "also a/2",
		`<p><math alttext="x^2"><msup><mi>x</mi><mn>2</mn></msup></math></p>`:                                                               "$x^2$",
	} {
		if got := epubText(t, `<body>`+body+`</body>`); got != "[Chapter 1]\n"+want {
			t.Errorf("%s\ngot  %q\nwant %q", body, got, want)
		}
	}
}

func TestAnOldBookKeepsItsAccents(t *testing.T) {
	files := unpacked(t, doctest.EPUB("Book", `<body><p>x</p></body>`))
	if text := epubText(t, `<?xml version="1.0" encoding="utf-8"?><body><p>Café M`+"\xfc"+`ller</p></body>`); text != "[Chapter 1]\nCafé M\ufffdller" {
		t.Errorf("one wrong byte: %q", text)
	}
	const chapter = "<html><body><p>Caf\xe9 M\xfcller</p></body></html>"
	for name, start := range map[string]string{
		"named":    `<?xml version="1.0" encoding="ISO-8859-1"?>`,
		"in Greek": `<?xml version='1.0' encoding='iso-8859-7'?>`,
		"without":  "",
	} {
		for file := range files {
			if strings.HasSuffix(file, "ch1.xhtml") {
				files[file] = start + chapter
			}
			if strings.HasSuffix(file, ".opf") {
				_, content, _ := strings.Cut(files[file], "?>")
				files[file] = `<?xml version="1.0" encoding="ISO-8859-1"?>` + strings.Replace(content, "Book", "Le Caf\xe9", 1)
			}
		}
		doc, err := document.NewReader().Read(t.Context(), "book.epub", fastZip(files))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		want := "Café Müller"
		if name == "in Greek" {
			want = "Cafι Mόller"
		}
		if doc.Sections[0].Text != want {
			t.Errorf("%s: got %q, want %q", name, doc.Sections[0].Text, want)
		}
	}
}
