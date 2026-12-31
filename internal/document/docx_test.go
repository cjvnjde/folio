package document_test

import (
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
