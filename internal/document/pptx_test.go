package document_test

import (
	"testing"

	"folio/internal/document"
	"folio/internal/document/doctest"
)

// slideText is what a presentation with one slide says, with these elements on the slide.
func slideText(t *testing.T, attributes, tree string) string {
	t.Helper()
	files := unpacked(t, doctest.PPTX("Talk"))
	delete(files, "ppt/slides/slide1.xml")
	delete(files, "ppt/slides/_rels/slide2.xml.rels")
	files["ppt/slides/slide2.xml"] = `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"` + attributes + `><p:cSld><p:spTree>` + tree + `</p:spTree></p:cSld></p:sld>`
	doc, err := document.NewReader().Read(t.Context(), "talk.pptx", fastZip(files))
	if err != nil {
		t.Fatal(err)
	}
	return doc.Sections[0].Text
}

func TestNumbersAndFormulasOfASlide(t *testing.T) {
	for _, tc := range []struct{ paragraph, want string }{
		{`<a:r><a:t>10</a:t></a:r><a:r><a:rPr baseline="30000"/><a:t>6</a:t></a:r><a:r><a:rPr/><a:t> cells, H</a:t></a:r><a:r><a:rPr baseline="-25000"/><a:t>2</a:t></a:r><a:r><a:t>O</a:t></a:r>`, "10^6 cells, H2O"},
		{`<a:r><a:t>So </a:t></a:r><mc:AlternateContent><mc:Choice Requires="a14"><a14:m><m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath></a14:m></mc:Choice><mc:Fallback><a:r><a:t>a picture</a:t></a:r></mc:Fallback></mc:AlternateContent>`, "So a/b"},
	} {
		if got := slideText(t, "", `<p:sp><p:txBody><a:p>`+tc.paragraph+`</a:p></p:txBody></p:sp>`); got != tc.want {
			t.Errorf("got %q, want %q", got, tc.want)
		}
	}
}

// Somebody could take a slide for empty, or one that isn't shown for a part of the talk.
func TestWhatASlideHasBesideText(t *testing.T) {
	frame := func(kind string) string {
		return `<p:graphicFrame><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/` + kind + `"/></a:graphic></p:graphicFrame>`
	}
	const text = `<p:sp><p:txBody><a:p><a:r><a:t>Hello</a:t></a:r></a:p></p:txBody></p:sp>`
	for _, tc := range []struct{ attributes, tree, want string }{
		{"", frame("diagram"), "(A diagram, which can't be read)"},
		{"", text + frame("chart"), "Hello\n\n(A chart, which can't be read)"},
		{"", `<p:pic><p:blipFill/></p:pic>`, "(Only a picture, without text)"},
		{"", text + `<p:pic><p:blipFill/></p:pic>`, "Hello"},
		{` show="0"`, text, "(Hidden slide)\n\nHello"},
		{` show="1"`, text, "Hello"},
	} {
		if got := slideText(t, tc.attributes, tc.tree); got != tc.want {
			t.Errorf("got %q, want %q", got, tc.want)
		}
	}
}
