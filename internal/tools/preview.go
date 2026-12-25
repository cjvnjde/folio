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

	_ "golang.org/x/image/webp"
)

// Pictures that a model can look at. SVG is text.
var pictureTypes = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}

// IsPicture tells whether a model can look at content of this type.
func IsPicture(mime string) bool { return slices.Contains(pictureTypes, mime) }

var errPreview = errors.New("this picture cannot be shown")

// Preview is a smaller copy of a picture, turned upright. A photo can be much
// larger than what a model takes. The file itself never changes.
func Preview(f io.ReaderAt) ([]byte, error) {
	const maxBytes = 64 << 20
	source := func() io.Reader { return io.NewSectionReader(f, 0, maxBytes) }
	cfg, _, err := image.DecodeConfig(source())
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 32768 || cfg.Height > 32768 || cfg.Width*cfg.Height > 32<<20 {
		return nil, errPreview
	}
	img, _, err := image.Decode(source())
	if err != nil {
		return nil, errPreview
	}
	dst := upright(img, Orientation(source()), image.Pt(cfg.Width, cfg.Height), 1600)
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
