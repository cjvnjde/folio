package pdf_test

import (
	"bytes"
	"context"
	"errors"
	"image/jpeg"
	"os"
	"path/filepath"
	"testing"

	"folio/internal/pdf"
	"folio/internal/pdf/pdftest"
)

func TestAPDFIsReadAndDrawn(t *testing.T) {
	folder := t.TempDir()
	old := filepath.Join(folder, "v0")
	if err := os.Mkdir(old, 0o700); err != nil {
		t.Fatal(err)
	}
	r := pdf.NewReader(folder)
	file := pdftest.File("A title", "We reach 28.4 BLEU.", "", "The third page")
	doc, err := r.Read(t.Context(), file)
	if err != nil || doc.Title != "A title" || len(doc.Pages) != 3 || doc.Pages[0] != "We reach 28.4 BLEU." || doc.Pages[1] != "" || doc.Pages[2] != "The third page" {
		t.Fatalf("%q %v", doc, err)
	}
	if _, err := os.Stat(old); err == nil {
		t.Error("the machine code of an old version is still there")
	}
	pictures, err := r.Draw(t.Context(), file, []int{3, 1})
	if err != nil || len(pictures) != 2 {
		t.Fatal(len(pictures), err)
	}
	size, err := jpeg.DecodeConfig(bytes.NewReader(pictures[0]))
	if err != nil || size.Width > 1300 || size.Height > 1600 || max(size.Width, size.Height) < 1200 {
		t.Error(size, err)
	}
	for _, page := range []int{0, 4} {
		if _, err := r.Draw(t.Context(), file, []int{page}); !errors.Is(err, pdf.ErrNoPage) {
			t.Error(page, err)
		}
	}
	if _, err := r.Read(t.Context(), []byte("%PDF-1.7\nnothing else")); !errors.Is(err, pdf.ErrBroken) {
		t.Error(err)
	}
	if _, err := r.Read(t.Context(), make([]byte, pdf.MaxBytes+1)); !errors.Is(err, pdf.ErrTooLarge) {
		t.Error(err)
	}
	// The text is there without another look at the file.
	gone, stop := context.WithCancel(t.Context())
	stop()
	if again, err := r.Read(gone, file); err != nil || again.Title != "A title" {
		t.Error(again, err)
	}
	if _, err := r.Read(gone, pdftest.File("", "Another")); !errors.Is(err, context.Canceled) {
		t.Error(err)
	}
}
