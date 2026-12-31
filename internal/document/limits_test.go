package document_test

import (
	"errors"
	"fmt"
	"runtime"
	"strings"
	"testing"

	"folio/internal/document"
	"folio/internal/document/doctest"
)

const (
	sheetNS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`
	wordNS  = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`
)

// xlsxOf is a workbook with these rows in its sheets S1, S2 and so on, and more parts.
func xlsxOf(parts map[string]string, sheets ...string) []byte {
	files := map[string]string{}
	var list, rels strings.Builder
	for i, rows := range sheets {
		fmt.Fprintf(&list, `<sheet name="S%d" sheetId="%d" r:id="rId%d"/>`, i+1, i+1, i+1)
		fmt.Fprintf(&rels, `<Relationship Id="rId%d" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet%d.xml"/>`, i+1, i+1)
		files[fmt.Sprintf("xl/worksheets/sheet%d.xml", i+1)] = `<worksheet ` + sheetNS + `><sheetData>` + rows + `</sheetData></worksheet>`
	}
	files["xl/workbook.xml"] = `<workbook ` + sheetNS + ` xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` + list.String() + `</sheets></workbook>`
	files["xl/_rels/workbook.xml.rels"] = `<Relationships>` + rels.String() + `</Relationships>`
	for name, part := range parts {
		files[name] = part
	}
	return fastZip(files)
}

// docxOf is a Word file with this body, and more parts.
func docxOf(parts map[string]string, body string) []byte {
	files := map[string]string{"word/document.xml": `<w:document ` + wordNS + `><w:body>` + body + `</w:body></w:document>`}
	for name, part := range parts {
		files[name] = part
	}
	return fastZip(files)
}

// used is how many megabytes of memory something takes in all.
func used(f func()) uint64 {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return (after.TotalAlloc - before.TotalAlloc) >> 20
}

// Each of these files has only a few kilobytes, apart from the notebooks, which aren't packed.
func TestASmallFileCantFillTheMemory(t *testing.T) {
	long := strings.Repeat("A", 1<<20)
	shared := map[string]string{"xl/sharedStrings.xml": `<sst ` + sheetNS + `><si><t>` + long + `</t></si></sst>`}
	const cell = `<c t="s"><v>0</v></c>`
	wide := `<row>` + strings.Repeat(cell, 200) + `</row>`
	rows := strings.Repeat(`<row>`+cell+`</row>`, 300)
	link := map[string]string{"word/_rels/document.xml.rels": `<Relationships><Relationship Id="a" Type="x/hyperlink" TargetMode="External" Target="https://example.org/` + long + `"/></Relationships>`}
	const million = 1 << 20
	for name, data := range map[string][]byte{
		"tags.epub":     doctest.EPUB("Tags", `<body>`+strings.Repeat(`<p>`, 5*million)),
		"open.epub":     doctest.EPUB("Tags", `<body><p>`+openTags("<b id=\"%d\"/>", 400)+strings.Repeat(`<p>word`, 100_000)),
		"cells.ipynb":   []byte(`{"nbformat":4,"cells":[` + strings.Repeat(`{},`, 5*million) + `{}]}`),
		"outputs.ipynb": []byte(`{"nbformat":4,"cells":[{"cell_type":"code","outputs":[` + strings.Repeat(`{},`, 5*million) + `{}]}]}`),
		"row.xlsx":      xlsxOf(shared, wide),
		"sheets.xlsx":   xlsxOf(shared, rows, rows, wide),
		"links.docx":    docxOf(link, `<w:p>`+strings.Repeat(`<w:hyperlink r:id="a"><w:r><w:t>ab</w:t></w:r></w:hyperlink>`, 200)+`</w:p>`),
		"formula.docx":  docxOf(nil, `<w:p><m:oMath>`+strings.Repeat(`<m:r/>`, 4*million)+`</m:oMath></w:p>`),
		"table.docx":    docxOf(nil, `<w:tbl><w:tr>`+strings.Repeat(`<w:tc/>`, 200)+`</w:tr>`+strings.Repeat(`<w:tr><w:tc/></w:tr>`, 90_000)+`</w:tbl>`),
	} {
		var doc document.Document
		var err error
		memory := used(func() { doc, err = document.NewReader().Read(t.Context(), name, data) })
		text, _ := doc.Joined()
		if err != nil && !errors.Is(err, document.ErrTooLarge) || len(text) > 16<<20 || memory > 200 {
			t.Errorf("%s with %d KB: %d MB of text from %d MB of memory, %v", name, len(data)>>10, len(text)>>20, memory, err)
		}
	}
}

func openTags(tag string, n int) string {
	var out strings.Builder
	for i := range n {
		fmt.Fprintf(&out, tag, i)
	}
	return out.String()
}

func TestASheetAfterALongOneIsNamed(t *testing.T) {
	shared := map[string]string{"xl/sharedStrings.xml": `<sst ` + sheetNS + `><si><t>` + strings.Repeat("A", 1<<20-1000) + `</t></si></sst>`}
	doc, err := document.NewReader().Read(t.Context(), "long.xlsx", xlsxOf(shared,
		strings.Repeat(`<row><c t="s"><v>0</v></c></row>`, 20), `<row><c><v>7</v></c></row>`))
	if err != nil || len(doc.Sections) != 2 {
		t.Fatal(err, len(doc.Sections))
	}
	if end := doc.Sections[0].Text; !strings.HasSuffix(end, "(truncated at row 16 of 20; use sheet and range in read_asset to read specific cells)") {
		t.Error(end[len(end)-200:])
	}
	if text := doc.Sections[1].Text; !strings.Contains(text, "| 7 |") {
		t.Error(text)
	}
}

func TestManyLinksInAParagraphStayWhole(t *testing.T) {
	link := map[string]string{"word/_rels/document.xml.rels": `<Relationships><Relationship Id="a" Type="x/hyperlink" TargetMode="External" Target="https://example.org"/></Relationships>`}
	body := `<w:p>` + strings.Repeat(`<w:r><w:t>so </w:t></w:r><w:hyperlink r:id="a"><w:r><w:t> here </w:t></w:r></w:hyperlink>`, 5000) + `</w:p>`
	var doc document.Document
	var err error
	memory := used(func() { doc, err = document.NewReader().Read(t.Context(), "links.docx", docxOf(link, body)) })
	want := strings.TrimSpace(strings.Repeat("so  [here](https://example.org) ", 5000))
	if err != nil || doc.Sections[0].Text != want || memory > 50 {
		t.Errorf("%d MB of memory, %v", memory, err)
	}
}
