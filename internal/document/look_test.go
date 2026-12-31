package document_test

import (
	"archive/zip"
	"bytes"
	"errors"
	"image"
	"image/png"
	"io"
	"maps"
	"strings"
	"testing"

	"folio/internal/document"
	"folio/internal/document/doctest"
)

func pngOf(t *testing.T, width, height int) string {
	t.Helper()
	var out bytes.Buffer
	if err := png.Encode(&out, image.NewGray(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return out.String()
}

func lookAt(t *testing.T, format document.Format, data []byte) document.View {
	t.Helper()
	view, err := document.Look(t.Context(), format, data)
	if err != nil {
		t.Fatal(err)
	}
	return view
}

func wantHTML(t *testing.T, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

// The search tells the number of a part, so both readers must count the same ones.
func TestThePartsToLookAtAreThoseOfTheText(t *testing.T) {
	for format, data := range map[document.Format][]byte{
		document.FormatDOCX: doctest.DOCX("A"), document.FormatXLSX: doctest.XLSX("A"), document.FormatPPTX: doctest.PPTX("A"), document.FormatEPUB: doctest.EPUB("A"),
	} {
		_, sections, err := document.ExtractSections(t.Context(), "a."+string(format), data)
		if err != nil {
			t.Fatal(err)
		}
		view := lookAt(t, format, data)
		if len(view.Parts) != len(sections) {
			t.Errorf("%s: %d parts for %d sections", format, len(view.Parts), len(sections))
			continue
		}
		for i, part := range view.Parts {
			if part.Name != "" && !strings.Contains(sections[i], part.Name) {
				t.Errorf("%s: %q is not in %q", format, part.Name, sections[i])
			}
		}
	}
}

func TestTheLookOfWord(t *testing.T) {
	rels := `<Relationships><Relationship Id="p1" Type="x/image" Target="media/a.png"/><Relationship Id="p2" Type="x/image" Target="media/b.emf"/>` +
		`<Relationship Id="l1" Type="x/hyperlink" Target="https://example.org/?a=1&amp;b=2" TargetMode="External"/><Relationship Id="l2" Type="x/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>`
	parts := map[string]string{
		"word/_rels/document.xml.rels": rels,
		"word/media/a.png":             pngOf(t, 40, 20),
		"word/media/b.emf":             "a drawing of Windows",
		"word/styles.xml":              `<w:styles ` + wordNS + `><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style></w:styles>`,
		"word/numbering.xml":           `<w:numbering ` + wordNS + `><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
	}
	run := func(format, text string) string {
		return `<w:r><w:rPr>` + format + `</w:rPr><w:t xml:space="preserve">` + text + `</w:t></w:r>`
	}
	p := func(inside string) string { return `<w:p>` + inside + `</w:p>` }
	point := func(level, text string) string {
		return p(`<w:pPr><w:numPr><w:ilvl w:val="` + level + `"/><w:numId w:val="1"/></w:numPr></w:pPr>` + run("", text))
	}
	drawing := func(id string) string {
		return `<w:r><w:drawing><inline><extent cx="1905000" cy="952500"/><docPr id="1" descr="A &quot;map&quot;"/><graphic><blip r:embed="` + id + `"/></graphic></inline></w:drawing></w:r>`
	}
	cell := func(more, text string) string {
		return `<w:tc><w:tcPr>` + more + `</w:tcPr>` + p(run("", text)) + `</w:tc>`
	}
	for name, c := range map[string]struct{ body, want string }{
		"text": {
			p(run("<w:b/>", "Bo") + run("<w:b/>", "ld") + run(`<w:b w:val="0"/>`, " &lt;b&gt; ") + run("<w:i/><w:strike/>", "both") + run(`<w:vertAlign w:val="subscript"/>`, "2")),
			"<p><strong>Bold</strong> &lt;b&gt; <em><s>both</s></em><sub>2</sub></p>",
		},
		"links": {
			p(`<w:hyperlink r:id="l1">`+run("", "good")+`</w:hyperlink>`+run("", " and ")) + p(`<w:hyperlink r:id="l2">`+run("", "bad")+`</w:hyperlink>`),
			`<p><a href="https://example.org/?a=1&amp;b=2">good</a> and</p><p>bad</p>`,
		},
		"a list that goes on": {
			point("0", "One") + point("1", "Deep") + point("0", "Two") + p(run("", "Between")) + point("0", "Three"),
			`<ol><li>One<ul><li>Deep</li></ul></li><li>Two</li></ol><p>Between</p><ol start="3"><li>Three</li></ol>`,
		},
		"a picture alone":               {p(drawing("p1")), `<p><img src="word/media/a.png" alt="A &#34;map&#34;" width="200" height="100"></p>`},
		"a picture that can't be shown": {p(drawing("p2")), `<p><em>(A picture that can’t be shown here)</em></p>`},
		"a table": {
			`<w:tbl><w:tr>` + cell(`<w:gridSpan w:val="2"/>`, "Wide") + `</w:tr><w:tr>` + cell("", "a") + cell("", "b") + `</w:tr></w:tbl>`,
			`<table><tr><th colspan="2">Wide</th></tr><tr><td>a</td><td>b</td></tr></table>`,
		},
	} {
		t.Run(name, func(t *testing.T) {
			view := lookAt(t, document.FormatDOCX, docxOf(parts, c.body))
			if len(view.Parts) != 1 {
				t.Fatalf("%d parts", len(view.Parts))
			}
			wantHTML(t, view.Parts[0].HTML, c.want)
		})
	}

	heading := func(text string) string { return p(`<w:pPr><w:pStyle w:val="H1"/></w:pPr>` + run("", text)) }
	view := lookAt(t, document.FormatDOCX, docxOf(parts, p(run("", "Before"))+heading("First")+p(run("", "Text"))+heading("Second")))
	if len(view.Parts) != 3 || view.Parts[0].Name != "" || view.Parts[1].Name != "First" || view.Parts[1].Level != 1 || view.Parts[2].Name != "Second" {
		t.Fatalf("%+v", view.Parts)
	}
	wantHTML(t, view.Parts[1].HTML, "<h1>First</h1><p>Text</p>")
}

func TestTheLookOfSlides(t *testing.T) {
	const ns = `xmlns:a="a" xmlns:p="p" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
	shape := func(kind, paragraphs string) string {
		return `<p:sp><p:nvSpPr><p:nvPr>` + kind + `</p:nvPr></p:nvSpPr><p:txBody>` + paragraphs + `</p:txBody></p:sp>`
	}
	line := func(props, text string) string {
		return `<a:p>` + props + `<a:r><a:rPr b="1"/><a:t>` + text + `</a:t></a:r></a:p>`
	}
	slide := `<p:sld ` + ns + ` show="0"><p:cSld><p:spTree>` + shape(`<p:ph type="title"/>`, line("", "Plan")) +
		shape(`<p:ph idx="1"/>`, line("", "One")+line(`<a:pPr lvl="1"/>`, "Deep")+line(`<a:pPr><a:buNone/></a:pPr>`, "Plain")) +
		shape("", line("", "A label")) +
		`<p:pic><p:nvPicPr><p:cNvPr id="4" name="x" descr="A bridge"/></p:nvPicPr><p:blipFill><a:blip r:embed="r1"/></p:blipFill><p:spPr><a:xfrm><a:ext cx="952500" cy="476250"/></a:xfrm></p:spPr></p:pic>` +
		`</p:spTree></p:cSld></p:sld>`
	notes := `<p:notes ` + ns + `><p:cSld><p:spTree>` + shape(`<p:ph type="body"/>`, line("", "Say &lt;this&gt;")) + `</p:spTree></p:cSld></p:notes>`
	data := doctest.Zip(map[string]string{
		"ppt/presentation.xml":             `<p:presentation ` + ns + `><p:sldIdLst><p:sldId id="1" r:id="s1"/></p:sldIdLst></p:presentation>`,
		"ppt/_rels/presentation.xml.rels":  `<Relationships><Relationship Id="s1" Type="x/slide" Target="slides/slide1.xml"/></Relationships>`,
		"ppt/slides/slide1.xml":            slide,
		"ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="r1" Type="x/image" Target="../media/a.png"/><Relationship Id="n1" Type="x/notesSlide" Target="../notesSlides/n1.xml"/></Relationships>`,
		"ppt/notesSlides/n1.xml":           notes,
		"ppt/media/a.png":                  pngOf(t, 10, 5),
	})
	view := lookAt(t, document.FormatPPTX, data)
	if len(view.Parts) != 1 {
		t.Fatalf("%d slides", len(view.Parts))
	}
	got := view.Parts[0]
	if got.Name != "Plan" || !got.Hidden {
		t.Errorf("%q, hidden: %t", got.Name, got.Hidden)
	}
	wantHTML(t, got.HTML, "<ul><li><strong>One</strong><ul><li><strong>Deep</strong></li></ul></li></ul><p><strong>Plain</strong></p><p><strong>A label</strong></p>")
	wantHTML(t, got.Notes, "<p>Say &lt;this&gt;</p>")
	if want := (document.Picture{Name: "ppt/media/a.png", Alt: "A bridge", Width: 100, Height: 50}); len(got.Pictures) != 1 || got.Pictures[0] != want {
		t.Errorf("pictures: %+v", got.Pictures)
	}
}

func bookWith(t *testing.T, more map[string]string, manifest string, chapters ...string) []byte {
	t.Helper()
	book := doctest.EPUB("Book", chapters...)
	z, err := zip.NewReader(bytes.NewReader(book), int64(len(book)))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{}
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		files[f.Name] = string(data)
	}
	files["OEBPS/content.opf"] = strings.Replace(files["OEBPS/content.opf"], "</manifest>", manifest+"</manifest>", 1)
	maps.Copy(files, more)
	return doctest.Zip(files)
}

func TestTheLookOfABook(t *testing.T) {
	more := map[string]string{
		"OEBPS/images/a.png": pngOf(t, 30, 60),
		"OEBPS/nav.xhtml":    `<html><body><nav epub:type="toc"><ol><li><a href="text/ch3.xhtml#x">The <i>second</i> one</a></li></ol></nav></body></html>`,
	}
	data := bookWith(t, more, `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
		`<html><body><svg><image xlink:href="../images/a.png"/></svg></body></html>`,
		`<html><head><title>Book</title><style>p{color:red}</style></head><body><h2>Start</h2><div onclick="evil()">Loose <b>text</b></div><div><p>In a box</p><p> </p></div><script>evil()</script><p><a href="ch3.xhtml">there</a> <a href="https://example.org">out</a><a href="javascript:x">no</a></p></body></html>`,
		`<html><head><title>Book</title></head><body><p>End<img src="../images/a.png" alt="A tower" onerror="x"/><img src="gone.png" alt="Lost"/></p></body></html>`,
	)
	view := lookAt(t, document.FormatEPUB, data)
	if len(view.Parts) != 2 {
		t.Fatalf("%d chapters", len(view.Parts))
	}
	// The cover has no number of its own.
	wantHTML(t, view.Parts[0].HTML, `<p><img src="OEBPS/images/a.png" alt="" width="30" height="60"></p><h2>Start</h2><p>Loose <b>text</b></p><p>In a box</p> <p>there <a href="https://example.org">out</a>no</p>`)
	wantHTML(t, view.Parts[1].HTML, `<p>End<img src="OEBPS/images/a.png" alt="A tower" width="30" height="60">[Lost]</p>`)
	if view.Parts[0].Name != "Start" || view.Parts[1].Name != "The second one" {
		t.Errorf("names: %q, %q", view.Parts[0].Name, view.Parts[1].Name)
	}
}

func TestTheNamesOfChaptersInAnOlderBook(t *testing.T) {
	ncx := `<ncx><navMap><navPoint><navLabel><text>Prologue</text></navLabel><content src="text/ch1.xhtml"/></navPoint></navMap></ncx>`
	view := lookAt(t, document.FormatEPUB, bookWith(t, map[string]string{"OEBPS/toc.ncx": ncx}, `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`, `<html><body><p>Once</p></body></html>`))
	if got := view.Parts[0].Name; got != "Prologue" {
		t.Errorf("%q", got)
	}
}

func TestTheLookOfSheets(t *testing.T) {
	text := func(at, value string) string {
		return `<c r="` + at + `" t="inlineStr"><is><t>` + value + `</t></is></c>`
	}
	view := lookAt(t, document.FormatXLSX, xlsxOf(nil,
		`<row r="2">`+text("B2", "Name")+text("D2", "Sum")+`</row><row r="9">`+text("C9", "x")+`</row>`, ``))
	sheet := view.Parts[0]
	if got := strings.Join(sheet.Columns, " "); got != "B C D" {
		t.Errorf("columns: %s", got)
	}
	if len(sheet.Rows) != 2 || sheet.Rows[0].Number != 2 || strings.Join(sheet.Rows[0].Cells, "|") != "Name||Sum" ||
		sheet.Rows[1].Number != 9 || strings.Join(sheet.Rows[1].Cells, "|") != "|x" || sheet.More {
		t.Errorf("%+v", sheet)
	}
	if empty := view.Parts[1]; empty.Name != "S2" || len(empty.Rows) != 0 {
		t.Errorf("an empty sheet: %+v", empty)
	}
}

func TestOnlyPicturesComeOutOfADocument(t *testing.T) {
	data := docxOf(map[string]string{"word/media/a.png": pngOf(t, 3, 2), "word/media/b.svg": `<svg xmlns="http://www.w3.org/2000/svg"><script>evil()</script></svg>`}, "")
	read := func(name string) (string, error) {
		_, mediaType, err := document.ReadPicture(bytes.NewReader(data), int64(len(data)), name)
		return mediaType, err
	}
	if mediaType, err := read("word/media/a.png"); err != nil || mediaType != "image/png" {
		t.Errorf("%q %v", mediaType, err)
	}
	for _, name := range []string{"word/media/b.svg", "word/document.xml"} {
		if _, err := read(name); !errors.Is(err, document.ErrUnsupported) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := read("../../etc/passwd"); err == nil {
		t.Error("no such picture")
	}
}
