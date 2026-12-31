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
