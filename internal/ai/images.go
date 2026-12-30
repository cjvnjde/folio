package ai

import (
	"bytes"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"slices"
	"strings"

	picturefile "folio/internal/picture"
	"folio/internal/wire"
)

const maxImageBytes = 16 << 20

// A picture is a whole PNG or JPEG within the size limits.
type picture struct {
	data      []byte
	mediaType string
	size      image.Point // as it is shown
	used      used        // for one that a model made
}

func parsePicture(data []byte) (picture, bool) {
	// Bound pixel allocation before decoding, then reject truncated image data.
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || format != "png" && format != "jpeg" || cfg.Width > 4096 || cfg.Height > 4096 || cfg.Width*cfg.Height > 8<<20 {
		return picture{}, false
	}
	if _, _, err := image.Decode(bytes.NewReader(data)); err != nil {
		return picture{}, false
	}
	size := picturefile.Size(bytes.NewReader(data))
	return picture{data: data, mediaType: "image/" + format, size: size}, true
}

// extension is the file extension that goes with the format.
func (p picture) extension() string { return strings.TrimPrefix(p.mediaType, "image/") }

func (s *Service) image(w http.ResponseWriter, r *http.Request) {
	cfg := s.Config()
	if !cfg.Configured || cfg.ImageModel == "" {
		wire.Fail(w, 503, "Image generation is not configured.")
		return
	}
	var q ImageRequest
	if !wire.Read(w, r, &q, maxRequestBytes) {
		return
	}
	if strings.TrimSpace(q.Prompt) == "" || strings.ContainsRune(q.Prompt, 0) {
		wire.Fail(w, 400, "Enter a valid image prompt.")
		return
	}
	if q.Model == "" {
		q.Model = cfg.ImageModel
	}
	if !slices.Contains(cfg.ImageModels, q.Model) {
		wire.Fail(w, 400, "Choose an available image model.")
		return
	}
	ctx, done, err := s.begin(r)
	if err != nil {
		refuse(w, err)
		return
	}
	defer done()
	p, raw, err := s.providerFor(q.Model)
	if err != nil {
		refuseProvider(ctx, w, err)
		return
	}
	result, err := p.generateImage(ctx, raw, q.Prompt, nil)
	if err != nil {
		refuseProvider(ctx, w, err)
		return
	}
	w.Header().Set("Content-Type", result.mediaType)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(result.data)
}
