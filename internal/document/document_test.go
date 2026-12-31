package document_test

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"folio/internal/document"
	"folio/internal/document/doctest"
)

func fastZip(files map[string]string) []byte {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	zw.RegisterCompressor(zip.Deflate, func(out io.Writer) (io.WriteCloser, error) {
		return flate.NewWriter(out, flate.BestSpeed)
	})
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			panic(err)
		}
		if _, err := io.WriteString(w, content); err != nil {
			panic(err)
		}
	}
	if err := zw.Close(); err != nil {
		panic(err)
	}
	return buf.Bytes()
}

// The browser offers a file to the assistant only if its list has the ending, too.
func TestTheBrowserKnowsTheSameFormats(t *testing.T) {
	code, err := os.ReadFile("../../web/src/vault/fileTypes.ts")
	if err != nil {
		t.Fatal(err)
	}
	list := regexp.MustCompile(`documentPath = /\\\.\(\?:([a-z|]+)\)\$/i`).FindSubmatch(code)
	if list == nil {
		t.Fatal("fileTypes.ts has no documentPath, or it looks different now")
	}
	var formats []string
	for _, format := range document.Formats {
		formats = append(formats, string(format))
	}
	if browser := strings.Split(string(list[1]), "|"); !slices.Equal(slices.Sorted(slices.Values(browser)), slices.Sorted(slices.Values(formats))) {
		t.Errorf("the browser has %v, and the server %v", browser, formats)
	}
}

func TestReadDOCX(t *testing.T) {
	data := doctest.DOCX("Neural Grant Draft")
	doc, err := document.Read(t.Context(), "Grant.docx", data)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Format != document.FormatDOCX || doc.Title != "Neural Grant Draft" {
		t.Fatalf("unexpected metadata: %+v", doc)
	}
	text, _ := doc.Joined()
	for _, want := range []string{
		"# Grant Overview",
		"We achieve 94.2% recall on the [benchmark](https://example.org/spec) suite.[^1][^e1]",
		"## Key Findings",
		"- Low memory footprint",
		"  - Runs on Raspberry Pi 5",
		"1. First numbered step",
		"Preferred choice text",
		`| Model | Score \| Latency |`,
		"| Alpha | 94.2 |",
		"## Footnotes",
		"[^1]: Evaluated across five independent folds.",
		"## Endnotes",
		"[^e1]: Full appendix available upon request.",
		"## Comments",
		"- **Reviewer A** (2026-10-12): Please clarify the ablation setup.",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("DOCX missing %q\nfull text:\n%s", want, text)
		}
	}
	for _, unwanted := range []string{"81.0%", "Duplicate fallback text", "[^-1]:"} {
		if strings.Contains(text, unwanted) {
			t.Errorf("DOCX leaked %q\nfull text:\n%s", unwanted, text)
		}
	}
}

func TestReadXLSX(t *testing.T) {
	data := doctest.XLSX("Catalyst Study")
	doc, err := document.Read(t.Context(), "Lab.xlsx", data)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Format != document.FormatXLSX || doc.Title != "Catalyst Study" || len(doc.Sheets) != 2 || doc.Sheets[0] != "Summary" || doc.Sheets[1] != "Lab Data" {
		t.Fatalf("unexpected workbook metadata: %+v", doc)
	}
	text, starts := doc.Joined()
	if len(starts) != 2 {
		t.Fatalf("expected 2 sheet sections, got %d", len(starts))
	}
	for _, want := range []string{
		"[Sheet 1: Summary]",
		"| Metric | Value | Passed |",
		"| Total Yield | 42.5 | TRUE |",
		"[Sheet 2: Lab Data]",
		"| Catalyst-A | 18.5 | 2026-01-01 |",
		"| Catalyst-B | 24 | 2026-01-02 |",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("XLSX missing %q\nfull text:\n%s", want, text)
		}
	}
	if strings.Contains(text, "ignored") {
		t.Errorf("phonetic ruby text leaked into shared string: %s", text)
	}

	// Sheet selection + formulas option.
	withFormulas, err := document.ReadXLSX(t.Context(), data, document.XLSXOptions{Sheet: "summary", Formulas: true})
	if err != nil {
		t.Fatal(err)
	}
	fText, _ := withFormulas.Joined()
	if !strings.Contains(fText, "42.5 (=SUM('Lab Data'!B2:B3))") || strings.Contains(fText, "Catalyst-A") {
		t.Errorf("unexpected formula/sheet output:\n%s", fText)
	}

	// Range with quoted sheet name.
	sliced, err := document.ReadXLSX(t.Context(), data, document.XLSXOptions{Range: "'Lab Data'!A1:B2"})
	if err != nil {
		t.Fatal(err)
	}
	sText, _ := sliced.Joined()
	if !strings.Contains(sText, "| Catalyst-A | 18.5 |") || strings.Contains(sText, "Catalyst-B") || strings.Contains(sText, "2026-01-01") {
		t.Errorf("unexpected range slice:\n%s", sText)
	}

	// Sheet by 1-based index.
	byIndex, err := document.ReadXLSX(t.Context(), data, document.XLSXOptions{Sheet: "2"})
	if err != nil {
		t.Fatal(err)
	}
	if len(byIndex.Sections) != 1 || byIndex.Sections[0].Name != "Lab Data" {
		t.Errorf("unexpected index selection: %+v", byIndex.Sections)
	}

	// Error cases.
	if _, err := document.ReadXLSX(t.Context(), data, document.XLSXOptions{Sheet: "NoSuchSheet"}); !errors.Is(err, document.ErrNoSheet) {
		t.Errorf("expected ErrNoSheet, got %v", err)
	}
	if _, err := document.ReadXLSX(t.Context(), data, document.XLSXOptions{Range: "Z1:A1"}); !errors.Is(err, document.ErrBadRange) {
		t.Errorf("expected ErrBadRange, got %v", err)
	}
	if _, err := document.ReadXLSX(t.Context(), data, document.XLSXOptions{Sheet: "Summary", Range: "'Lab Data'!A1:B2"}); !errors.Is(err, document.ErrBadRange) {
		t.Errorf("expected mismatched sheet/range ErrBadRange, got %v", err)
	}

	// Sparse workbook with stray cell at XFD1 must not OOM or allocate 16k empty columns.
	sparse := doctest.Zip(map[string]string{
		"xl/workbook.xml":            `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sparse" sheetId="1" r:id="rId1"/></sheets></workbook>`,
		"xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
		"xl/worksheets/sheet1.xml":   `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Left</t></is></c><c r="XFD1" t="inlineStr"><is><t>FarRight</t></is></c></row></sheetData></worksheet>`,
	})
	sparseDoc, err := document.Read(t.Context(), "sparse.xlsx", sparse)
	if err != nil {
		t.Fatal(err)
	}
	spText, _ := sparseDoc.Joined()
	if !strings.Contains(spText, "| Left | FarRight |") || len(spText) > 500 {
		t.Errorf("unexpected sparse output (%d bytes):\n%s", len(spText), spText)
	}
}

func TestReadPPTX(t *testing.T) {
	data := doctest.PPTX("Acoustics Talk")
	doc, err := document.Read(t.Context(), "Deck.pptx", data)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Format != document.FormatPPTX || doc.Title != "Acoustics Talk" || len(doc.Sections) != 2 {
		t.Fatalf("unexpected PPTX: %+v", doc)
	}
	text, _ := doc.Joined()
	for _, want := range []string{
		"[Slide 1]",
		"# Quantum Acoustics",
		"- Phonon waveguides",
		"  - Sub-kelvin cooling",
		"Speaker notes:\nMention the dilution refrigerator baseline.",
		"[Slide 2]",
		"# Measurements",
		"Grouped callout text",
		"| Device | Q-Factor |",
		"| Resonator-7 | 4.8e6 |",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("PPTX missing %q\nfull text:\n%s", want, text)
		}
	}
	// Slide order must follow presentation.xml (slide2 first, then slide1).
	if strings.Index(text, "Quantum Acoustics") > strings.Index(text, "Measurements") {
		t.Errorf("slides out of presentation.xml order:\n%s", text)
	}
}

func TestReadEPUB(t *testing.T) {
	data := doctest.EPUB("Statistical Mechanics")
	doc, err := document.Read(t.Context(), "Book.epub", data)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Format != document.FormatEPUB || doc.Title != "Statistical Mechanics" || len(doc.Sections) != 2 {
		t.Fatalf("unexpected EPUB: %+v", doc)
	}
	text, _ := doc.Joined()
	for _, want := range []string{
		"[Chapter 1]",
		"# Chapter One",
		"10^6",
		"[Chapter 2]",
		"| Monte Carlo | 0.03% |",
		"See earlier chapter.",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("EPUB missing %q\nfull text:\n%s", want, text)
		}
	}
	if strings.Contains(text, "evil()") || strings.Contains(text, "ch1.xhtml") {
		t.Errorf("EPUB failed to strip script or internal href:\n%s", text)
	}

	// Real DRM encryption must return ErrLocked.
	drmEPUB := doctest.Zip(map[string]string{
		"META-INF/encryption.xml": `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></enc:EncryptedData></encryption>`,
		"META-INF/container.xml":  `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>`,
		"content.opf":             `<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
		"c1.xhtml":                "",
	})
	if _, err := document.Read(t.Context(), "drm.epub", drmEPUB); !errors.Is(err, document.ErrLocked) {
		t.Errorf("expected ErrLocked for DRM EPUB, got %v", err)
	}
}

func TestReadIPYNB(t *testing.T) {
	data := doctest.IPYNB("FFT Notebook")
	doc, err := document.Read(t.Context(), "Analysis.ipynb", data)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Format != document.FormatIPYNB || doc.Title != "FFT Notebook" || len(doc.Sections) != 3 {
		t.Fatalf("unexpected IPYNB: %+v", doc)
	}
	text, _ := doc.Joined()
	for _, want := range []string{
		"[Cell 1 — markdown]",
		"# Spectral Analysis",
		"[Cell 2 — code (python)]",
		"````python",
		"Peak frequency: 440.0",
		"[Attached output: image/png]",
		"[Cell 3 — raw]",
		`Raw LaTeX note: \alpha + \beta`,
	} {
		if !strings.Contains(text, want) {
			t.Errorf("IPYNB missing %q\nfull text:\n%s", want, text)
		}
	}
	if strings.Contains(text, "iVBORw0KGgo") || strings.Contains(text, "\x1b[32m") {
		t.Errorf("IPYNB leaked raw base64 or ANSI escapes:\n%s", text)
	}
}

func TestSecurityLimitsAndMalformedFiles(t *testing.T) {
	// 1. Single-entry ZIP bomb (>32 MiB decompressed from tiny compressed XML).
	bomb := fastZip(map[string]string{
		"word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>` + strings.Repeat("A", 33<<20) + `</w:t></w:r></w:p></w:body></w:document>`,
	})
	if len(bomb) > 1<<20 {
		t.Fatalf("bomb didn't compress as expected: %d bytes", len(bomb))
	}
	if _, err := document.Read(t.Context(), "bomb.docx", bomb); !errors.Is(err, document.ErrTooLarge) {
		t.Errorf("expected ErrTooLarge for single-entry ZIP bomb, got %v", err)
	}

	// 2. Cumulative multi-entry ZIP bomb (3 x 25 MiB = 75 MiB > 64 MiB cap).
	big := strings.Repeat("x", 25<<20)
	multiBomb := fastZip(map[string]string{
		"META-INF/container.xml": `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>`,
		"content.opf": `<package xmlns="http://www.idpf.org/2007/opf"><manifest>
			<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
			<item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
			<item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>
		</manifest><spine><itemref idref="a"/><itemref idref="b"/><itemref idref="c"/></spine></package>`,
		"a.xhtml": "<p>" + big + "</p>",
		"b.xhtml": "<p>" + big + "</p>",
		"c.xhtml": "<p>" + big + "</p>",
	})
	if _, err := document.Read(t.Context(), "multi.epub", multiBomb); !errors.Is(err, document.ErrTooLarge) {
		t.Errorf("expected ErrTooLarge for cumulative ZIP bomb, got %v", err)
	}

	// 3. Too many ZIP entries (>4096).
	var manyBuf bytes.Buffer
	zw := zip.NewWriter(&manyBuf)
	for i := range 4100 {
		w, _ := zw.Create(fmt.Sprintf("f%d.txt", i))
		_, _ = w.Write([]byte("x"))
	}
	_ = zw.Close()
	if _, err := document.Read(t.Context(), "many.docx", manyBuf.Bytes()); !errors.Is(err, document.ErrTooLarge) {
		t.Errorf("expected ErrTooLarge for excessive ZIP entries, got %v", err)
	}

	// 4. OLE2 password-encrypted Office document.
	ole2 := append([]byte{0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1}, make([]byte, 64)...)
	for _, ext := range []string{"locked.docx", "locked.xlsx", "locked.pptx"} {
		if _, err := document.Read(t.Context(), ext, ole2); !errors.Is(err, document.ErrLocked) {
			t.Errorf("%s: expected ErrLocked for OLE2 header, got %v", ext, err)
		}
	}

	// 5. Corrupt / non-matching files.
	for _, tc := range []struct {
		name string
		data []byte
	}{
		{"bad.docx", []byte("not a zip")},
		{"empty.docx", doctest.Zip(map[string]string{"unrelated.txt": "hi"})},
		{"bad.xlsx", doctest.Zip(map[string]string{"unrelated.txt": "hi"})},
		{"bad.pptx", doctest.Zip(map[string]string{"unrelated.txt": "hi"})},
		{"bad.epub", doctest.Zip(map[string]string{"unrelated.txt": "hi"})},
		{"bad.ipynb", []byte("{not json")},
		{"notnb.ipynb", []byte(`{"hello":"world"}`)},
	} {
		if _, err := document.Read(t.Context(), tc.name, tc.data); !errors.Is(err, document.ErrBroken) {
			t.Errorf("%s: expected ErrBroken, got %v", tc.name, err)
		}
	}

	// 6. HTML table colspan bomb inside EPUB must not blow up.
	colspanBomb := doctest.EPUB("Bomb", `<html><body><table><tr><td colspan="999999">Safe cell text</td></tr></table></body></html>`)
	if doc, err := document.Read(t.Context(), "colspan.epub", colspanBomb); err != nil {
		t.Fatalf("colspan bomb should degrade cleanly to plain text: %v", err)
	} else if txt, _ := doc.Joined(); !strings.Contains(txt, "Safe cell text") {
		t.Errorf("lost cell text after flattening colspan bomb: %s", txt)
	}
}

func TestExtractTextAndCache(t *testing.T) {
	r := document.NewReader()
	docx := doctest.DOCX("Cached Doc")
	d1, err := r.Read(t.Context(), "a.docx", docx)
	if err != nil {
		t.Fatal(err)
	}
	d2, err := r.Read(t.Context(), "renamed.docx", docx)
	if err != nil || d1.Title != d2.Title {
		t.Fatalf("cache hit failed: %v %+v", err, d2)
	}
	txt, err := document.ExtractText(t.Context(), "a.docx", docx)
	if err != nil || !strings.Contains(txt, "94.2%") {
		t.Fatalf("ExtractText failed: %v %q", err, txt)
	}
	title, secs, err := document.ExtractSections(t.Context(), "a.docx", docx)
	if err != nil || title != "Cached Doc" || len(secs) < 2 {
		t.Fatalf("ExtractSections failed: %v title=%q secs=%d", err, title, len(secs))
	}
}
