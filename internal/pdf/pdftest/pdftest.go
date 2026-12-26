// Package pdftest makes small PDFs for tests, and something that reads them.
package pdftest

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"folio/internal/pdf"
)

// Reader is the same for all tests of a package. The machine code of PDFium stays in a
// folder for temporary files, because it takes a second to make.
var Reader = sync.OnceValue(func() *pdf.Reader {
	return pdf.NewReader(filepath.Join(os.TempDir(), "folio-test-pdf", filepath.Base(os.Args[0])))
})

// File is a PDF with a line of text on each page. An empty one has nothing on it, as
// a scan. The words can't have parentheses or backslashes. Pages with the same text share
// it, so that a file can be shorter than its text, as those that are compressed.
func File(title string, pages ...string) []byte {
	out := bytes.Buffer{}
	var places []int
	object := func(format string, args ...any) {
		places = append(places, out.Len())
		fmt.Fprintf(&out, "%d 0 obj\n"+format+"\nendobj\n", append([]any{len(places)}, args...)...)
	}
	out.WriteString("%PDF-1.7\n")
	object("<</Type/Catalog/Pages 2 0 R>>")
	kids := ""
	for i := range pages {
		kids += fmt.Sprintf("%d 0 R ", 5+2*i)
	}
	object("<</Type/Pages/Count %d/Kids[%s]>>", len(pages), kids)
	object("<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>")
	object("<</Title(%s)>>", title)
	for i, text := range pages {
		first := slices.Index(pages, text)
		object("<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F 3 0 R>>>>/Contents %d 0 R>>", 6+2*first)
		if first < i {
			object("null")
			continue
		}
		draw := ""
		if text != "" {
			draw = "BT /F 18 Tf 72 700 Td (" + text + ") Tj ET"
		}
		object("<</Length %d>>stream\n%s\nendstream", len(draw), draw)
	}
	start := out.Len()
	fmt.Fprintf(&out, "xref\n0 %d\n0000000000 65535 f \n", len(places)+1)
	for _, at := range places {
		fmt.Fprintf(&out, "%010d 00000 n \n", at)
	}
	fmt.Fprintf(&out, "trailer<</Size %d/Root 1 0 R/Info 4 0 R>>\nstartxref\n%d\n%%%%EOF\n", len(places)+1, start)
	return out.Bytes()
}
