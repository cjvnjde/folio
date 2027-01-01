package document_test

import (
	"strings"
	"testing"

	"folio/internal/document"
)

// wordText is what a Word file with this body says.
func wordText(t *testing.T, parts map[string]string, body string) string {
	t.Helper()
	doc, err := document.NewReader().Read(t.Context(), "a.docx", docxOf(parts, body))
	if err != nil {
		t.Fatal(err)
	}
	text, _ := doc.Joined()
	return text
}

func wordParagraph(text string) string { return `<w:p><w:r><w:t>` + text + `</w:t></w:r></w:p>` }

func TestTheFieldsOfAFormStayInTheirTable(t *testing.T) {
	cell := func(text string) string { return `<w:tc>` + wordParagraph(text) + `</w:tc>` }
	field := func(content string) string {
		return `<w:sdt><w:sdtPr><w:alias w:val="Field"/></w:sdtPr><w:sdtContent>` + content + `</w:sdtContent></w:sdt>`
	}
	got := wordText(t, nil, `<w:tbl><w:tblPr/>`+
		`<w:tr>`+cell("Name")+cell("Score")+`</w:tr>`+
		`<w:tr>`+field(cell("Ada"))+cell("99")+`</w:tr>`+
		field(field(`<w:tr>`+cell("Bob")+field(cell("42"))+`</w:tr>`)+`<w:tr>`+cell("Eve")+cell("7")+`</w:tr>`)+
		`<w:tr><w:customXml>`+cell("Max")+cell("8")+`</w:customXml></w:tr>`+
		`</w:tbl>`)
	want := "| Name | Score |\n| --- | --- |\n| Ada | 99 |\n| Bob | 42 |\n| Eve | 7 |\n| Max | 8 |"
	if got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

// Word itself gives the IDs -1 and 0 to the lines above the notes.
func TestTheFirstNoteCanHaveTheNumberZero(t *testing.T) {
	note := func(kind, id, attributes, text string) string {
		return `<w:` + kind + ` w:id="` + id + `"` + attributes + `>` + wordParagraph(text) + `</w:` + kind + `>`
	}
	lines := func(kind string) string {
		return note(kind, "-1", ` w:type="separator"`, "line") + note(kind, "5", ` w:type="continuationSeparator"`, "line") + note(kind, "6", ` w:type="continuationNotice"`, "goes on")
	}
	got := wordText(t, map[string]string{
		"word/footnotes.xml": `<w:footnotes ` + wordNS + `>` + lines("footnote") + note("footnote", "0", "", "The first.") + note("footnote", "1", ` w:type="normal"`, "The second.") + `</w:footnotes>`,
		"word/endnotes.xml":  `<w:endnotes ` + wordNS + `>` + lines("endnote") + note("endnote", "0", "", "At the end.") + `</w:endnotes>`,
	}, `<w:p><w:r><w:t>One</w:t><w:footnoteReference w:id="0"/><w:t>, two</w:t><w:footnoteReference w:id="1"/><w:t>, three</w:t><w:endnoteReference w:id="0"/></w:r></w:p>`)
	want := "One[^0], two[^1], three[^e0]\n\n## Footnotes\n\n[^0]: The first.\n[^1]: The second.\n\n## Endnotes\n\n[^e0]: At the end."
	if got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

// A list needs no numbers of its own when its style has them, as in what python-docx writes.
func TestAStyleMakesAList(t *testing.T) {
	style := func(id, name, more string) string {
		return `<w:style w:type="paragraph" w:styleId="` + id + `"><w:name w:val="` + name + `"/>` + more + `</w:style>`
	}
	list := func(id string) string { return `<w:pPr><w:numPr><w:numId w:val="` + id + `"/></w:numPr></w:pPr>` }
	level := func(n, kind string) string {
		return `<w:lvl w:ilvl="` + n + `"><w:numFmt w:val="` + kind + `"/></w:lvl>`
	}
	parts := map[string]string{
		"word/styles.xml": `<w:styles ` + wordNS + `>` + style("ListBullet", "List Bullet", list("1")) + style("Mine", "Mine", `<w:basedOn w:val="ListBullet"/>`) +
			style("ListNumber", "List Number", list("2")) + style("Heading1", "heading 1", list("2")) + style("Plain", "Plain", `<w:basedOn w:val="ListBullet"/>`+list("0")) + `</w:styles>`,
		"word/numbering.xml": `<w:numbering ` + wordNS + `><w:abstractNum w:abstractNumId="0">` + level("0", "bullet") + level("1", "bullet") + `</w:abstractNum><w:abstractNum w:abstractNumId="1">` + level("0", "decimal") + `</w:abstractNum>` +
			`<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
	}
	line := func(style, more, text string) string {
		return `<w:p><w:pPr><w:pStyle w:val="` + style + `"/>` + more + `</w:pPr><w:r><w:t>` + text + `</w:t></w:r></w:p>`
	}
	got := wordText(t, parts, line("Heading1", "", "Tools")+line("ListBullet", "", "Hammer")+line("Mine", `<w:numPr><w:ilvl w:val="1"/></w:numPr>`, "Small one")+line("ListNumber", "", "Take it")+
		line("Plain", "", "No list")+line("ListBullet", `<w:numPr><w:numId w:val="0"/></w:numPr>`, "Nor this"))
	if want := "# Tools\n\n- Hammer\n  - Small one\n1. Take it\n\nNo list\n\nNor this"; got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

// Numbers above the line, and formulas. 10^9 is not 109, and a/b is not ab.
func TestNumbersAndFormulasOfWord(t *testing.T) {
	run := func(position, text string) string {
		return `<w:r><w:rPr><w:b/><w:vertAlign w:val="` + position + `"/></w:rPr><w:t xml:space="preserve">` + text + `</w:t></w:r>`
	}
	r := func(text string) string { return `<m:r><m:t>` + text + `</m:t></m:r>` }
	in := func(name, content string) string { return `<m:` + name + `>` + content + `</m:` + name + `>` }
	property := func(name string, values ...string) string {
		out := `<m:` + name + `>`
		for i := 0; i < len(values); i += 2 {
			out += `<m:` + values[i] + ` m:val="` + values[i+1] + `"/>`
		}
		return out + `</m:` + name + `>`
	}
	for _, tc := range []struct{ body, want string }{
		{run("baseline", "10") + run("superscript", "-") + run("superscript", "9") + run("baseline", " m, H") + run("subscript", "2") + run("baseline", "O"), "10^-9 m, H2O"},
		{run("baseline", "the 1") + run("superscript", "st") + run("baseline", " of May 2023") + run("superscript", "4"), "the 1st of May 2023^4"},
		{run("baseline", "in 2023") + `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="4"/></w:r>`, "in 2023[^4]"},
		{`<w:r><w:t>10</w:t></w:r><w:hyperlink r:id="none">` + run("superscript", "6") + `</w:hyperlink><w:r><w:t> cells</w:t></w:r>`, "10^6 cells"},
		{r("E=m") + in("sSup", in("e", r("c"))+in("sup", r("2"))), "E=mc^2"},
		{in("f", in("num", r("a+b"))+in("den", r("8"))) + in("sSubSup", in("e", r("x"))+in("sub", r("i"))+in("sup", r("10"))), "(a+b)/8x_i^{10}"},
		{in("rad", property("radPr", "degHide", "1")+in("deg", "")+in("e", r("2"))) + r("+") + in("rad", in("deg", r("3"))+in("e", r("y"))), "√(2)+root3(y)"},
		{in("nary", property("naryPr", "chr", "∑")+in("sub", r("i=1"))+in("sup", r("n"))+in("e", in("sSub", in("e", r("x"))+in("sub", r("i"))))), "∑_{i=1}^n x_i"},
		{in("nary", in("sub", "")+in("sup", "")+in("e", r("f"))), "∫ f"},
		{in("func", in("fName", in("limLow", in("e", r("lim"))+in("lim", r("x→0"))))+in("e", in("d", property("dPr", "begChr", "[", "endChr", "")+in("e", r("a"))+in("e", r("b"))))), "lim_{x→0} [a|b"},
		{in("d", in("e", in("m", in("mr", in("e", r("1"))+in("e", r("0")))+in("mr", in("e", r("0"))+in("e", r("1")))))), "(1, 0; 0, 1)"},
		{in("sPre", in("sub", r("6"))+in("sup", r("14"))+in("e", r("C"))) + `<w:del><m:r><m:t>gone</m:t></m:r></w:del>`, "_6^{14}C"},
	} {
		body := tc.body
		if strings.Contains(body, "<m:") {
			body = `<m:oMathPara><m:oMath>` + body + `</m:oMath></m:oMathPara>`
		}
		if got := wordText(t, nil, `<w:p xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">`+body+`</w:p>`); got != tc.want {
			t.Errorf("got %q, want %q", got, tc.want)
		}
	}
}

// Word keeps what a paragraph or a run was like before a change that it tracks.
func TestATrackedChangeCountsAsItIsNow(t *testing.T) {
	before := func(kind, properties string) string {
		return `<w:` + kind + `Change w:id="1" w:author="A"><w:` + kind + `>` + properties + `</w:` + kind + `></w:` + kind + `Change>`
	}
	line := func(now, was, text string) string {
		return `<w:p><w:pPr>` + now + before("pPr", was) + `</w:pPr><w:r><w:t>` + text + `</w:t></w:r></w:p>`
	}
	style := func(id string) string { return `<w:pStyle w:val="` + id + `"/>` }
	run := func(now, was, text string) string {
		return `<w:r><w:rPr>` + now + before("rPr", was) + `</w:rPr><w:t>` + text + `</w:t></w:r>`
	}
	raised := `<w:vertAlign w:val="superscript"/>`
	cell := `<w:tc><w:tcPr>` + before("tcPr", `<w:gridSpan w:val="2"/>`) + `</w:tcPr>` + wordParagraph("A") + `</w:tc><w:tc>` + wordParagraph("B") + `</w:tc>`
	got := wordText(t, nil, line(style("Heading2"), style("Normal"), "Methods")+line(style("Normal"), style("Heading2"), "Plain now")+
		line("", `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`, "No point any more")+
		`<w:p><w:r><w:t>10</w:t></w:r>`+run(raised, "", "9")+`<w:r><w:t xml:space="preserve"> cells, not </w:t></w:r>`+run("", raised, "8")+`</w:p>`+
		`<w:tbl><w:tr>`+cell+`</w:tr></w:tbl>`)
	want := "## Methods\n\nPlain now\n\nNo point any more\n\n10^9 cells, not 8\n\n| A | B |\n| --- | --- |"
	if got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

func TestSymbolsOfWordAreLetters(t *testing.T) {
	sign := func(font, place string) string { return `<w:sym w:font="` + font + `" w:char="` + place + `"/>` }
	line := func(content string) string {
		return `<w:p><w:r><w:t xml:space="preserve">5 </w:t>` + content + `<w:t>g</w:t></w:r></w:p>`
	}
	got := wordText(t, nil, line(sign("Symbol", "F06D"))+line(sign("Symbol", "61")+sign("Symbol", "F0B1")+sign("Symbol", "F0A3")+sign("Symbol", "F0AE")+sign("Symbol", "F0FE")+sign("Symbol", "F07E"))+
		line(sign("Wingdings", "F0FC")+sign("Wingdings", "F021"))+line(sign("Cambria Math", "2264")+sign("Webdings", "F061"))+line(`<w:ptab w:alignment="right"/>`))
	if want := "5 μg\n\n5 α±≤→⎭∼g\n\n5 ✓�g\n\n5 ≤�g\n\n5 \tg"; got != want {
		t.Errorf("got\n%q\nwant\n%q", got, want)
	}
}

func TestARowOfWordStaysBelowItsColumns(t *testing.T) {
	row := func(properties string, cells ...string) string {
		text := `<w:tr><w:trPr>` + properties + `</w:trPr>`
		for _, cell := range cells {
			text += `<w:tc>` + wordParagraph(cell) + `</w:tc>`
		}
		return text + `</w:tr>`
	}
	body := `<w:tbl>` + row("", "A", "B", "C") + row(`<w:gridBefore w:val="1"/>`, "2", "3") + row(`<w:del w:id="1" w:author="A"/>`, "", "", "") + `</w:tbl>`
	if got, want := wordText(t, nil, body), "| A | B | C |\n| --- | --- | --- |\n|  | 2 | 3 |"; got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
	view, err := document.Look(t.Context(), document.FormatDOCX, docxOf(nil, body))
	if want := `<table><tr><th>A</th><th>B</th><th>C</th></tr><tr><td></td><td>2</td><td>3</td></tr></table>`; err != nil || view.Parts[0].HTML != want {
		t.Errorf("got %v, %v, want %s", view.Parts, err, want)
	}
}
