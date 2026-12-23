package ai

import (
	"bytes"
	"encoding/json/v2"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"slices"
	"strings"

	"folio/internal/vault"
	"folio/internal/wire"
)

func (s *Service) image(w http.ResponseWriter, r *http.Request) {
	cfg := s.Config()
	if !cfg.Configured || cfg.ImageModel == "" {
		wire.Fail(w, 503, "Image generation is not configured.")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBytes))
	if err != nil {
		wire.Fail(w, 413, "Image request is too large.")
		return
	}
	var q ImageRequest
	if json.Unmarshal(body, &q, json.RejectUnknownMembers(true)) != nil || strings.TrimSpace(q.Prompt) == "" || strings.ContainsRune(q.Prompt, 0) {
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

	ctx, done := s.beginRequest(w, r)
	if done == nil {
		return
	}
	defer done()
	if q.Source != nil && !s.loadImage(w, q.Source) {
		return
	}
	data, mediaType, err := s.provider.generateImage(ctx, q)
	if err != nil {
		failRequest(ctx, w, err)
		return
	}
	w.Header().Set("Content-Type", mediaType)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(data)
}

func (s *Service) loadImage(w http.ResponseWriter, src *ImageSource) bool {
	if !vault.ValidID(src.ID) || src.Hash == "" {
		wire.Fail(w, 400, "Choose a saved image to edit.")
		return false
	}
	file, entry, err := s.docs.Asset(src.ID)
	if err != nil {
		wire.Fail(w, 400, "The original image is unavailable.")
		return false
	}
	defer file.Close()
	if entry.Hash != src.Hash {
		wire.Fail(w, 409, "The image changed. Open the current image and try again.")
		return false
	}
	src.data, err = io.ReadAll(io.LimitReader(file, (16<<20)+1))
	if err != nil || len(src.data) > 16<<20 {
		wire.Fail(w, 400, "Choose an image up to 16 MiB.")
		return false
	}
	src.format = imageFormat(src.data)
	if src.format == "" {
		wire.Fail(w, 400, "Choose a PNG or JPEG within the image size limits.")
		return false
	}
	return true
}

func imageFormat(data []byte) string {
	// Bound pixel allocation before decoding, then reject truncated image data.
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || format != "png" && format != "jpeg" || cfg.Width > 4096 || cfg.Height > 4096 || cfg.Width*cfg.Height > 8<<20 {
		return ""
	}
	if _, _, err := image.Decode(bytes.NewReader(data)); err != nil {
		return ""
	}
	return format
}
