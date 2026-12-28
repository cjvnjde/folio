package tools

import (
	"image"
	"math"

	"golang.org/x/image/draw"
	"golang.org/x/image/math/f64"

	"folio/internal/pdf"
)

// upright draws a stored picture of this size the way it is shown, on a background
// and with its longer side reduced to at most limit pixels.
func upright(stored image.Image, orientation int, size image.Point, limit int, background image.Image, how draw.Transformer) *image.RGBA {
	return uprightArea(stored, orientation, size, pdf.Area{Width: 100, Height: 100}, limit, background, how)
}

// uprightArea does the same with an area of what is shown.
func uprightArea(stored image.Image, orientation int, size image.Point, area pdf.Area, limit int, background image.Image, how draw.Transformer) *image.RGBA {
	w, h := float64(size.X), float64(size.Y)
	matrix := f64.Aff3{1, 0, 0, 0, 1, 0}
	switch orientation {
	case 2:
		matrix = f64.Aff3{-1, 0, w, 0, 1, 0}
	case 3:
		matrix = f64.Aff3{-1, 0, w, 0, -1, h}
	case 4:
		matrix = f64.Aff3{1, 0, 0, 0, -1, h}
	case 5:
		matrix = f64.Aff3{0, 1, 0, 1, 0, 0}
	case 6:
		matrix = f64.Aff3{0, -1, h, 1, 0, 0}
	case 7:
		matrix = f64.Aff3{0, -1, h, -1, 0, w}
	case 8:
		matrix = f64.Aff3{0, 1, 0, -1, 0, w}
	}
	if orientation >= 5 {
		size.X, size.Y = size.Y, size.X
	}
	left, top := int(area.X*float64(size.X)/100), int(area.Y*float64(size.Y)/100)
	size.X, size.Y = max(1, int(math.Round(area.Width*float64(size.X)/100))), max(1, int(math.Round(area.Height*float64(size.Y)/100)))
	longest := max(size.X, size.Y, limit)
	matrix[2], matrix[5] = matrix[2]-float64(left), matrix[5]-float64(top)
	for i := range matrix {
		matrix[i] *= float64(limit) / float64(longest)
	}
	shown := image.NewRGBA(image.Rect(0, 0, max(1, size.X*limit/longest), max(1, size.Y*limit/longest)))
	draw.Draw(shown, shown.Bounds(), background, image.Point{}, draw.Src)
	how.Transform(shown, matrix, stored, stored.Bounds(), draw.Over, nil)
	return shown
}
