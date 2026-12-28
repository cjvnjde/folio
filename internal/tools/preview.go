package tools

import (
	"bytes"
	"errors"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"slices"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"

	"folio/internal/pdf"
	"folio/internal/picture"
)

// Pictures that a model can look at. SVG is text.
var pictureTypes = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}

// IsPicture tells whether a model can look at content of this type.
func IsPicture(mime string) bool { return slices.Contains(pictureTypes, mime) }

var errPreview = errors.New("this picture cannot be shown")

// decode reads a picture, and tells how it has to be turned.
func decode(f io.ReaderAt) (img image.Image, orientation int, size image.Point, err error) {
	const maxBytes = 64 << 20
	source := func() io.Reader { return io.NewSectionReader(f, 0, maxBytes) }
	cfg, _, err := image.DecodeConfig(source())
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 32768 || cfg.Height > 32768 || cfg.Width*cfg.Height > 32<<20 {
		return nil, 0, image.Point{}, errPreview
	}
	if img, _, err = image.Decode(source()); err != nil {
		return nil, 0, image.Point{}, errPreview
	}
	return img, picture.Orientation(source()), image.Pt(cfg.Width, cfg.Height), nil
}

// Preview is a smaller copy of a picture, turned upright. A photo can be much
// larger than what a model takes. The file itself never changes.
func Preview(f io.ReaderAt) ([]byte, error) {
	img, orientation, size, err := decode(f)
	if err != nil {
		return nil, err
	}
	return small(upright(img, orientation, size, 1600, image.White, draw.ApproxBiLinear))
}

// Detail is an area of a picture as it is shown, as sharp as the file has it.
func Detail(f io.ReaderAt, area pdf.Area) ([]byte, error) {
	img, orientation, size, err := decode(f)
	if err != nil {
		return nil, err
	}
	return small(uprightArea(img, orientation, size, area, 1600, image.White, draw.ApproxBiLinear))
}

// small writes a picture for a model.
func small(dst image.Image) ([]byte, error) {
	var out bytes.Buffer
	for _, quality := range []int{85, 70} {
		out.Reset()
		if err := jpeg.Encode(&out, dst, &jpeg.Options{Quality: quality}); err != nil {
			return nil, errPreview
		}
		if out.Len() <= 2<<20 {
			return out.Bytes(), nil
		}
	}
	return nil, errPreview
}
