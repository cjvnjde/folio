package pdf_test

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"math"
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
	pictures, err := r.Draw(t.Context(), file, []pdf.View{{Page: 3}, {Page: 1, Area: pdf.Area{X: 10, Y: 5, Width: 40, Height: 10}}})
	if err != nil || len(pictures) != 2 {
		t.Fatal(len(pictures), err)
	}
	size, err := jpeg.DecodeConfig(bytes.NewReader(pictures[0]))
	if err != nil || size.Width > 1300 || size.Height > 1600 || max(size.Width, size.Height) < 1200 {
		t.Error(size, err)
	}
	// The words of the first page are large in a view of only them.
	detail, err := jpeg.Decode(bytes.NewReader(pictures[1]))
	if err != nil {
		t.Fatal(err)
	}
	// 40 % of 612 points by 10 % of 792.
	if b := detail.Bounds(); b.Dx() < 1200 || math.Abs(float64(b.Dx())/float64(b.Dy())-244.8/79.2) > 0.02 {
		t.Error(b)
	}
	if ink := inkOf(detail); ink < 0.02 {
		t.Error("the detail shows another place:", ink)
	}
	for _, page := range []int{0, 4} {
		if _, err := r.Draw(t.Context(), file, []pdf.View{{Page: page}}); !errors.Is(err, pdf.ErrNoPage) {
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

// inkOf is how much of a picture is dark.
func inkOf(img image.Image) float64 {
	dark, b := 0, img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if color.GrayModel.Convert(img.At(x, y)).(color.Gray).Y < 128 {
				dark++
			}
		}
	}
	return float64(dark) / float64(b.Dx()*b.Dy())
}
