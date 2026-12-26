package ai

import (
	"bytes"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"slices"
	"strings"

	"folio/internal/tools"
	"folio/internal/vault"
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
	size := image.Pt(cfg.Width, cfg.Height)
	if tools.Orientation(bytes.NewReader(data)) >= 5 {
		size.X, size.Y = size.Y, size.X
	}
	return picture{data: data, mediaType: "image/" + format, size: size}, true
}

// extension is the file extension that goes with the format.
func (p picture) extension() string { return strings.TrimPrefix(p.mediaType, "image/") }

// picture reads the saved image that a request names.
func (s *Service) picture(src ImageSource) (picture, error) {
	if !vault.ValidID(src.ID) || src.Hash == "" {
		return picture{}, requestError{400, "Choose a saved image to edit."}
	}
	file, entry, err := s.docs.Asset(src.ID)
	if err != nil {
		return picture{}, requestError{400, "The original image is unavailable."}
	}
	defer file.Close()
	if entry.Hash != src.Hash {
		return picture{}, requestError{409, "The image changed. Open the current image and try again."}
	}
	data, err := io.ReadAll(io.LimitReader(file, maxImageBytes+1))
	if err != nil || len(data) > maxImageBytes {
		return picture{}, requestError{400, "Choose an image up to 16 MiB."}
	}
	p, ok := parsePicture(data)
	if !ok {
		return picture{}, requestError{400, "Choose a PNG or JPEG within the image size limits."}
	}
	return p, nil
}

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
	var source *picture
	if q.Source != nil {
		original, err := s.picture(*q.Source)
		if err != nil {
			refuse(w, err)
			return
		}
		source = &original
	}
	result, err := s.provider.generateImage(ctx, q.Model, q.Prompt, source)
	if err != nil {
		refuseProvider(ctx, w, err)
		return
	}
	w.Header().Set("Content-Type", result.mediaType)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(result.data)
}
