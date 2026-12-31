package tools

import (
	"bytes"
	"encoding/base64"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"folio/internal/document/doctest"
	"folio/internal/pdf/pdftest"
)

func runTool(t *testing.T, tool Tool, c *Call, args string) (Fields, error) {
	t.Helper()
	c.Context = t.Context()
	return tool.Run(c, []byte(args))
}

func TestReadAssetDocuments(t *testing.T) {
	docx := doctest.DOCX("Neural Grant Draft")
	xlsx := doctest.XLSX("Catalyst Study")
	pptx := doctest.PPTX("Acoustics Talk")
	epub := doctest.EPUB("Statistical Mechanics")
	ipynb := doctest.IPYNB("FFT Notebook")
	bib := "@article{smith2026,\n  title={Fast Attention},\n  author={Smith, Alice}\n}\n"
	zipWithDoc := doctest.Zip(map[string]string{
		"nested/Grant.docx": string(docx),
	})

	c := &Call{
		PDFs: pdftest.Reader(),
		Files: library{texts: map[string]string{
			"Papers/Grant.docx":     string(docx),
			"Data/Lab.xlsx":         string(xlsx),
			"Talks/Deck.pptx":       string(pptx),
			"Books/StatMech.epub":   string(epub),
			"Code/Analysis.ipynb":   string(ipynb),
			"Refs/papers.bib":       bib,
			"Refs/citations.ris":    "TY  - JOUR\nTI  - Quantum Optics\nER  -\n",
			"Refs/style.csl":        `<?xml version="1.0"?><style><info><title>Nature</title></info></style>`,
			"Notes/research.org":    "* Heading\nSome org-mode notes.\n",
			"Archive/bundle.zip":    string(zipWithDoc),
			"Papers/LargeText.docx": string(doctest.Zip(map[string]string{"word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>` + strings.Repeat("Repeated sentence for pagination testing. ", 1200) + `FINAL_MARKER</w:t></w:r></w:p></w:body></w:document>`})),
		}},
	}

	// DOCX full read + find.
	out, err := runTool(t, readAsset, c, `{"id":"Papers/Grant.docx"}`)
	if err != nil {
		t.Fatal(err)
	}
	if out["title"] != "Neural Grant Draft" || !strings.Contains(out["text"].(string), "94.2%") || !strings.Contains(out["text"].(string), "## Footnotes") {
		t.Fatalf("unexpected DOCX output: %+v", out)
	}
	foundOut, err := runTool(t, readAsset, c, `{"id":"Papers/Grant.docx","find":"five independent folds"}`)
	if err != nil {
		t.Fatal(err)
	}
	if places := foundOut["found"].([]docPlace); len(places) != 1 || !strings.Contains(places[0].Text, "independent folds") {
		t.Fatalf("unexpected DOCX find: %+v", foundOut)
	} else {
		// Offset returned by find must work directly in read_asset.
		atOut, err := runTool(t, readAsset, c, `{"id":"Papers/Grant.docx","offset":`+jsonInt(places[0].Offset)+`}`)
		if err != nil || !strings.Contains(atOut["text"].(string), "independent folds") {
			t.Fatalf("DOCX offset jump failed: %v %+v", err, atOut)
		}
	}

	// DOCX find on a heading must include surrounding paragraph context (not just the heading alone).
	fnHeading, err := runTool(t, readAsset, c, `{"id":"Papers/Grant.docx","find":"footnotes"}`)
	if err != nil {
		t.Fatal(err)
	}
	if places := fnHeading["found"].([]docPlace); len(places) == 0 || !strings.Contains(places[0].Text, "five independent folds") {
		t.Fatalf("expected DOCX heading find to include surrounding footnote context: %+v", fnHeading)
	}

	// DOCX pagination when extracted text is larger than compressed file size!
	p1, err := runTool(t, readAsset, c, `{"id":"Papers/LargeText.docx"}`)
	if err != nil || p1["nextOffset"] == nil {
		t.Fatalf("expected pagination on LargeText.docx: %v %+v", err, p1)
	}
	nextOff := p1["nextOffset"].(int)
	if int64(nextOff) <= int64(len(c.Files.(library).texts["Papers/LargeText.docx"])) {
		t.Fatalf("expected extracted offset (%d) > compressed file size (%d)", nextOff, len(c.Files.(library).texts["Papers/LargeText.docx"]))
	}
	p2, err := runTool(t, readAsset, c, `{"id":"Papers/LargeText.docx","offset":`+jsonInt(nextOff)+`}`)
	if err != nil || !strings.Contains(p2["text"].(string), "FINAL_MARKER") || p2["nextOffset"] != nil {
		t.Fatalf("second chunk failed: %v %+v", err, p2)
	}

	// XLSX default + sheet + range + formulas.
	xOut, err := runTool(t, readAsset, c, `{"id":"Data/Lab.xlsx"}`)
	if err != nil {
		t.Fatal(err)
	}
	if sheets := xOut["sheets"].([]string); len(sheets) != 2 || sheets[0] != "Summary" || sheets[1] != "Lab Data" {
		t.Fatalf("unexpected sheets: %+v", xOut)
	}
	xForm, err := runTool(t, readAsset, c, `{"id":"Data/Lab.xlsx","sheet":"Summary","formulas":true}`)
	if err != nil || !strings.Contains(xForm["text"].(string), "(=SUM('Lab Data'!B2:B3))") {
		t.Fatalf("unexpected XLSX formulas output: %v %+v", err, xForm)
	}
	xRange, err := runTool(t, readAsset, c, `{"id":"Data/Lab.xlsx","range":"'Lab Data'!A1:B2"}`)
	if err != nil || !strings.Contains(xRange["text"].(string), "Catalyst-A") || strings.Contains(xRange["text"].(string), "Catalyst-B") {
		t.Fatalf("unexpected XLSX range output: %v %+v", err, xRange)
	}

	// PPTX read + page jump + find.
	sOut, err := runTool(t, readAsset, c, `{"id":"Talks/Deck.pptx","page":2}`)
	if err != nil || sOut["slides"] != 2 || !strings.HasPrefix(sOut["text"].(string), "[Slide 2]") || !strings.Contains(sOut["text"].(string), "Resonator-7") {
		t.Fatalf("unexpected PPTX slide 2: %v %+v", err, sOut)
	}
	sFind, err := runTool(t, readAsset, c, `{"id":"Talks/Deck.pptx","find":"dilution refrigerator"}`)
	if err != nil {
		t.Fatal(err)
	}
	if places := sFind["found"].([]docPlace); len(places) != 1 || places[0].Page != 1 || places[0].Label != "Slide 1" {
		t.Fatalf("unexpected PPTX find: %+v", sFind)
	}

	// EPUB read + chapter jump.
	eOut, err := runTool(t, readAsset, c, `{"id":"Books/StatMech.epub","page":2}`)
	if err != nil || eOut["chapters"] != 2 || !strings.HasPrefix(eOut["text"].(string), "[Chapter 2]") || !strings.Contains(eOut["text"].(string), "Monte Carlo") {
		t.Fatalf("unexpected EPUB chapter 2: %v %+v", err, eOut)
	}

	// IPYNB read + cell jump + stripped base64.
	nbOut, err := runTool(t, readAsset, c, `{"id":"Code/Analysis.ipynb","page":2}`)
	if err != nil || nbOut["cells"] != 3 || !strings.HasPrefix(nbOut["text"].(string), "[Cell 2 — code (python)]") || strings.Contains(nbOut["text"].(string), "iVBORw0KGgo") {
		t.Fatalf("unexpected IPYNB cell 2: %v %+v", err, nbOut)
	}

	// Plain-text academic formats (.bib, .ris, .csl, .org), including lines:true anchors.
	for _, tc := range []struct{ id, want string }{
		{"Refs/papers.bib", "1#"},
		{"Refs/citations.ris", "Quantum Optics"},
		{"Refs/style.csl", "Nature"},
		{"Notes/research.org", "org-mode notes"},
	} {
		tOut, err := runTool(t, readAsset, c, `{"id":"`+tc.id+`","lines":true}`)
		if err != nil || !strings.Contains(tOut["text"].(string), tc.want) {
			t.Fatalf("%s failed: %v %+v", tc.id, err, tOut)
		}
	}

	// DOCX nested inside a vault ZIP archive.
	zOut, err := runTool(t, readAsset, c, `{"id":"Archive/bundle.zip/nested/Grant.docx"}`)
	if err != nil || !strings.Contains(zOut["text"].(string), "Grant Overview") {
		t.Fatalf("nested ZIP DOCX failed: %v %+v", err, zOut)
	}

	// MCP raw:true still returns Base64 bytes of DOCX.
	rawCall := *c
	rawCall.Limits.Raw = 1 << 20
	rawOut, err := runTool(t, readAsset, &rawCall, `{"id":"Papers/Grant.docx","raw":true}`)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := base64.StdEncoding.DecodeString(rawOut["dataBase64"].(string))
	if err != nil || !bytes.Equal(decoded, docx) {
		t.Fatalf("raw DOCX mismatch: %v", err)
	}

	// Invalid argument combinations return clear problems.
	for _, args := range []string{
		`{"id":"Papers/Grant.docx","page":1}`,
		`{"id":"Papers/Grant.docx","show":[1]}`,
		`{"id":"Papers/Grant.docx","sheet":"Summary"}`,
		`{"id":"Talks/Deck.pptx","page":99}`,
		`{"id":"Data/Lab.xlsx","sheet":"Missing"}`,
		`{"id":"Data/Lab.xlsx","range":"BAD!RANGE"}`,
	} {
		if _, err := runTool(t, readAsset, c, args); err == nil {
			t.Errorf("expected error for %s", args)
		}
	}
}

func TestGrepDocuments(t *testing.T) {
	c := &Call{
		PDFs: pdftest.Reader(),
		Files: library{texts: map[string]string{
			"Research/Notes.md":    "Baseline experiment notes.\n",
			"Research/refs.bib":    "@article{a, title={Catalyst Baseline}}\n",
			"Research/Grant.docx":  string(doctest.DOCX("Grant")),
			"Research/Lab.xlsx":    string(doctest.XLSX("Lab")),
			"Research/Deck.pptx":   string(doctest.PPTX("Deck")),
			"Research/Book.epub":   string(doctest.EPUB("Book")),
			"Research/Study.ipynb": string(doctest.IPYNB("Study")),
			"Research/bundle.zip":  string(doctest.Zip(map[string]string{"inside.docx": string(doctest.DOCX("Inside"))})),
		}},
	}

	// Folder search without glob searches .md and .bib, skips 5 office/book/notebook docs.
	got := grepped(t, c, `{"pattern":"Baseline","path":"Research","flags":"-i -l"}`)
	if !strings.Contains(got, "Research/Notes.md") || !strings.Contains(got, "Research/refs.bib") || !strings.Contains(got, `"documentsNotSearched":5`) {
		t.Fatalf("unexpected folder grep without glob: %s", got)
	}

	// Opt-in via glob searches documents.
	got = grepped(t, c, `{"pattern":"94\\.2%|Catalyst-A|Resonator-7|Monte Carlo|Peak frequency","path":"Research","flags":"-l -g '*.{docx,xlsx,pptx,epub,ipynb}'"}`)
	for _, want := range []string{"Research/Grant.docx", "Research/Lab.xlsx", "Research/Deck.pptx", "Research/Book.epub", "Research/Study.ipynb"} {
		if !strings.Contains(got, want) {
			t.Errorf("glob grep missed %s: %s", want, got)
		}
	}
	if strings.Contains(got, "documentsNotSearched") {
		t.Errorf("documentsNotSearched should be omitted when all docs were matched by glob: %s", got)
	}

	// Direct file path returns exact byte offset usable by read_asset.
	got = grepped(t, c, `{"pattern":"Resonator-7","path":"Research/Deck.pptx"}`)
	var parsed struct {
		Files []struct {
			Matches []struct {
				Offset int    `json:"offset"`
				Text   string `json:"text"`
			} `json:"matches"`
		} `json:"files"`
	}
	if err := json.Unmarshal([]byte(got), &parsed); err != nil || len(parsed.Files) != 1 || len(parsed.Files[0].Matches) != 1 {
		t.Fatalf("direct PPTX grep failed: %s %v", got, err)
	}
	atOut, err := runTool(t, readAsset, c, `{"id":"Research/Deck.pptx","offset":`+jsonInt(parsed.Files[0].Matches[0].Offset)+`}`)
	if err != nil || !strings.Contains(atOut["text"].(string), "Resonator-7") {
		t.Fatalf("read_asset with grep offset failed: %v %+v", err, atOut)
	}

	// Grep inside a ZIP archive targeting a DOCX file.
	got = grepped(t, c, `{"pattern":"94\\.2%","path":"Research/bundle.zip/inside.docx"}`)
	if !strings.Contains(got, "94.2%") {
		t.Fatalf("grep inside zip docx failed: %s", got)
	}
}

func TestOpenURLAndDownloadDocuments(t *testing.T) {
	docx := doctest.DOCX("Remote Manuscript")
	xlsx := doctest.XLSX("Remote Data")
	pptx := doctest.PPTX("Remote Slides")
	epub := doctest.EPUB("Remote Book")
	ipynb := doctest.IPYNB("Remote Notebook")

	files := map[string]struct {
		ct   string
		body []byte
	}{
		"/files/paper.docx":     {"application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx},
		"/files/data.xlsx":      {"application/octet-stream", xlsx},
		"/files/slides.pptx":    {"application/octet-stream", pptx},
		"/files/book.epub":      {"application/epub+zip", epub},
		"/files/demo.ipynb":     {"text/plain; charset=utf-8", ipynb},
		"/files/refs.bib":       {"text/plain; charset=utf-8", []byte("@book{knuth, title={TAOCP}}\n")},
		"/files/fake.docx":      {"application/zip", doctest.Zip(map[string]string{"hello.txt": "not a docx"})},
		"/files/html-trap.docx": {"text/html; charset=utf-8", []byte("<html><body>Sign in to view</body></html>")},
	}

	a := NewWebAccess(WebConfig{PDFs: pdftest.Reader()})
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		f, ok := files[r.URL.Path]
		if !ok {
			return &http.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
		}
		return &http.Response{
			StatusCode: 200,
			Header:     http.Header{"Content-Type": {f.ct}},
			Body:       io.NopCloser(bytes.NewReader(f.body)),
			Request:    r,
		}, nil
	})
	c := &Call{Context: t.Context(), Web: a, Files: library{}, Changes: &saver{}}

	// open_url across all 5 rich formats.
	for _, tc := range []struct{ path, want string }{
		{"/files/paper.docx", "94.2%"},
		{"/files/data.xlsx", "Catalyst-A"},
		{"/files/slides.pptx", "Quantum Acoustics"},
		{"/files/book.epub", "Monte Carlo"},
		{"/files/demo.ipynb", "[Cell 2 — code (python)]"},
	} {
		out, err := a.open(c, openArgs{URL: "https://example.org" + tc.path})
		if err != nil || !strings.Contains(out["text"].(string), tc.want) {
			t.Errorf("open_url %s: err=%v out=%+v", tc.path, err, out)
		}
	}

	// open_url supports find and page on remote PPTX/EPUB/XLSX, and quote verification.
	found, err := a.open(c, openArgs{URL: "https://example.org/files/slides.pptx", pdfArgs: pdfArgs{Find: "Resonator-7"}})
	if err != nil || len(found["found"].([]docPlace)) != 1 {
		t.Fatalf("open_url find on PPTX failed: %v %+v", err, found)
	}
	if q, err := a.Quoted(t.Context(), "https://example.org/files/paper.docx", "Evaluated across five independent folds"); err != nil || !q.Found {
		t.Fatalf("remote DOCX quote check failed: %+v %v", q, err)
	}

	// grep on a remote DOCX URL.
	got := grepped(t, c, `{"pattern":"ablation setup","path":"https://example.org/files/paper.docx"}`)
	if !strings.Contains(got, "ablation setup") {
		t.Fatalf("grep on remote DOCX failed: %s", got)
	}

	// download valid documents & .bib succeeds; fake zip masquerading as .docx and HTML trap fail.
	for _, tc := range []struct {
		urlPath, dest, wantPath string
	}{
		{"/files/paper.docx", "", "assets/paper.docx"},
		{"/files/data.xlsx", "Data/Lab.xlsx", "Data/Lab.xlsx"},
		{"/files/slides.pptx", "", "assets/slides.pptx"},
		{"/files/book.epub", "", "assets/book.epub"},
		{"/files/demo.ipynb", "", "assets/demo.ipynb"},
		{"/files/refs.bib", "", "assets/refs.bib"},
		{"/files/fake.docx", "", ""},
		{"/files/html-trap.docx", "", ""},
	} {
		s := &saver{}
		dc := &Call{Context: t.Context(), Web: a, Files: library{}, Changes: s}
		out, err := download.Run(dc, []byte(`{"url":"https://example.org`+tc.urlPath+`","path":"`+tc.dest+`"}`))
		if tc.wantPath == "" {
			if _, ok := AsProblem(err); !ok {
				t.Errorf("expected problem for %s, got out=%+v err=%v", tc.urlPath, out, err)
			}
			continue
		}
		if err != nil || out["path"] != tc.wantPath {
			t.Errorf("download %s: err=%v out=%+v", tc.urlPath, err, out)
		}
	}
}

func jsonInt(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

// A sheet can have thousands of rows, and a chapter of a book a hundred pages.
func TestFindGoesThroughALongPartOfADocument(t *testing.T) {
	text := strings.Builder{}
	fmt.Fprint(&text, "[Sheet 1: Data]\n| Place | Name |\n| --- | --- |\n")
	for i := range 2000 {
		name := "Meier"
		if i%40 == 7 {
			name = "Zoë Miller"
		}
		fmt.Fprintf(&text, "| Row %d | %s |\n", i, name)
	}
	second := text.Len()
	fmt.Fprint(&text, "[Sheet 2: More]\n"+strings.Repeat("word ", 1700)+"zoë miller"+strings.Repeat(" word", 1700))
	v := docView{unit: "sheet", text: text.String(), starts: []int{0, second}, labels: []string{"Data", "More"}}
	find := func(words string, page, offset int) ([]docPlace, int) {
		out := Fields{}
		if err := v.part(&Call{}, pdfArgs{Find: words, Page: page}, offset, out); err != nil {
			t.Fatal(err)
		}
		next, _ := out["nextOffset"].(int)
		return out["found"].([]docPlace), next
	}
	rows, next := map[string]bool{}, 0
	for calls := 1; ; calls++ {
		var found []docPlace
		found, next = find("zoë miller", 0, next)
		for _, place := range found {
			line, _, _ := strings.Cut(v.text[place.Offset:], "\n")
			rows[line] = true
			if place.Page == 1 && (!strings.HasSuffix(line, "| Zoë Miller |") || !strings.Contains(place.Text, line)) || place.Page == 2 && !strings.Contains(place.Text, "zoë miller") {
				t.Fatalf("%+v is at %.100q", place, line)
			}
		}
		if next == 0 {
			if calls != 3 {
				t.Errorf("%d calls", calls)
			}
			break
		}
	}
	if len(rows) != 51 {
		t.Errorf("found %d of 51 places", len(rows))
	}
	if found, next := find("miller", 2, 0); len(found) != 1 || found[0].Page != 2 || next != 0 {
		t.Errorf("from the second sheet: %+v %d", found, next)
	}
	// The words of one row, and those that are only somewhere in the sheet.
	if found, _ := find("miller 1967", 0, 0); len(found) != 1 || !strings.HasPrefix(v.text[found[0].Offset:], "| Row 1967 |") {
		t.Errorf("in a row: %+v", found)
	}
	if found, _ := find("meier 1967", 0, 0); len(found) == 0 || found[0].Page != 1 {
		t.Errorf("in a sheet: %+v", found)
	}
}

func TestFindGoesThroughAWholeDocument(t *testing.T) {
	text := strings.Builder{}
	for i := range 30 {
		fmt.Fprintf(&text, "## Day %d\n\nWe saw a heron.\n\n", i)
	}
	v := docView{text: text.String()}
	first, second := Fields{}, Fields{}
	if err := v.part(&Call{}, pdfArgs{Find: "heron"}, 0, first); err != nil {
		t.Fatal(err)
	}
	next, _ := first["nextOffset"].(int)
	if err := v.part(&Call{}, pdfArgs{Find: "heron"}, next, second); err != nil {
		t.Fatal(err)
	}
	places := append(first["found"].([]docPlace), second["found"].([]docPlace)...)
	if len(places) != 30 || places[29].Label != "Day 29" || second["nextOffset"] != nil {
		t.Errorf("%d places, %v, %v", len(places), next, second)
	}
}

func TestReadingOnInAPartOfASpreadsheet(t *testing.T) {
	row := `<row><c t="inlineStr"><is><t>` + strings.Repeat("long ", 2000) + `</t></is></c></row>`
	cells := `<row>` + strings.Repeat(`<c><v>1</v></c>`, 2000) + `</row>`
	workbook := func(first, second string) string {
		sheet := func(rows string) string {
			return `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` + rows + `</sheetData></worksheet>`
		}
		return string(doctest.Zip(map[string]string{
			"xl/workbook.xml":            `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="A" sheetId="1" r:id="r1"/><sheet name="B" sheetId="2" r:id="r2"/></sheets></workbook>`,
			"xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
			"xl/worksheets/sheet1.xml":   sheet(first),
			"xl/worksheets/sheet2.xml":   sheet(second),
		}))
	}
	c := &Call{Files: library{texts: map[string]string{
		"Long.xlsx":  workbook(`<row><c><v>1</v></c></row>`, strings.Repeat(row, 10)),
		"Large.xlsx": workbook(strings.Repeat(cells, 300), `<row><c><v>7</v></c></row>`),
	}}}
	part, err := runTool(t, readAsset, c, `{"id":"Long.xlsx","sheet":"B"}`)
	if err != nil {
		t.Fatal(err)
	}
	if note, _ := part["note"].(string); part["nextOffset"] == nil || !strings.Contains(note, "same sheet") {
		t.Errorf("the first part says %q about what to send for the next one", note)
	}
	if part, err := runTool(t, readAsset, c, `{"id":"Long.xlsx"}`); err != nil || part["nextOffset"] == nil || part["note"] != nil {
		t.Errorf("the whole workbook: %v, %v", err, part["note"])
	}
	if _, err := runTool(t, readAsset, c, `{"id":"Large.xlsx"}`); err == nil || !strings.Contains(err.Error(), "sheet and range") {
		t.Errorf("a large workbook: %v", err)
	}
	if part, err := runTool(t, readAsset, c, `{"id":"Large.xlsx","sheet":"B"}`); err != nil || !strings.Contains(part["text"].(string), "| 7 |") {
		t.Errorf("a small sheet of a large workbook: %v", err)
	}
}
