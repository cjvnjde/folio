package ai

import (
	"bytes"
	"image"
	_ "image/gif"
	"image/jpeg"
	"io"
	"path"
	"strings"

	"folio/internal/vault"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

func raster(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif":
		return true
	}
	return false
}

// A high-resolution attachment can be much larger than a provider turn.
// Decode only when content is requested and never replace the original.
func (s *Service) imagePreview(entry vault.Entry) ([]byte, error) {
	f, current, err := s.docs.Asset(entry.ID)
	if err != nil {
		return nil, errContext
	}
	defer f.Close()
	if current != entry {
		return nil, errSnapshot
	}
	const maxBytes = 64 << 20
	source := func() io.Reader { return io.NewSectionReader(f, 0, maxBytes) }
	cfg, _, err := image.DecodeConfig(source())
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 32768 || cfg.Height > 32768 || cfg.Width*cfg.Height > 32<<20 {
		return nil, errContext
	}
	img, _, err := image.Decode(source())
	if err != nil {
		return nil, errContext
	}
	longest := max(cfg.Width, cfg.Height, 1600)
	dst := image.NewRGBA(image.Rect(0, 0, max(1, cfg.Width*1600/longest), max(1, cfg.Height*1600/longest)))
	draw.Draw(dst, dst.Bounds(), image.White, image.Point{}, draw.Src)
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), img, img.Bounds(), draw.Over, nil)
	var out bytes.Buffer
	for _, quality := range []int{85, 70} {
		out.Reset()
		if err := jpeg.Encode(&out, dst, &jpeg.Options{Quality: quality}); err != nil {
			return nil, errContext
		}
		if out.Len() <= 2<<20 {
			return out.Bytes(), nil
		}
	}
	return nil, errContext
}
