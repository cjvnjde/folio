package ai

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"slices"
	"strings"
)

type imageRequest struct {
	Model  string `json:"model"`
	Prompt string `json:"prompt"`
}

func (s *Service) image(w http.ResponseWriter, r *http.Request) {
	cfg := s.Config()
	if !cfg.Configured || cfg.ImageModel == "" {
		fail(w, 503, "Image generation is not configured.")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBytes))
	if err != nil {
		fail(w, 413, "Image request is too large.")
		return
	}
	var q imageRequest
	if json.Unmarshal(body, &q, json.RejectUnknownMembers(true)) != nil || strings.TrimSpace(q.Prompt) == "" || strings.ContainsRune(q.Prompt, 0) {
		fail(w, 400, "Enter a valid image prompt.")
		return
	}
	if q.Model == "" {
		q.Model = cfg.ImageModel
	}
	if !slices.Contains(cfg.ImageModels, q.Model) {
		fail(w, 400, "Choose an available image model.")
		return
	}

	ctx, done := s.beginRequest(w, r)
	if done == nil {
		return
	}
	data, mediaType, err := s.provider.generateImage(ctx, q)
	done()
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	w.Header().Set("Content-Type", mediaType)
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(data)
}

var errImage = errors.New("The AI endpoint did not return a valid image. Choose a model that returns base64 PNG or JPEG images.")

func (p *openAI) generateImage(ctx context.Context, q imageRequest) ([]byte, string, error) {
	res, err := p.post(ctx, "/images/generations", "application/json", q)
	if err != nil {
		return nil, "", err
	}
	defer res.Body.Close()
	// Decode exactly one inline image. Never follow a provider-supplied URL.
	var out struct {
		Data [1]struct {
			Image []byte `json:"b64_json"`
		} `json:"data"`
		Error *struct{} `json:"error"`
	}
	body := &io.LimitedReader{R: res.Body, N: (24 << 20) + 1}
	if json.UnmarshalRead(body, &out) != nil || body.N == 0 || out.Error != nil {
		return nil, "", errImage
	}
	data := out.Data[0].Image
	if len(data) == 0 || len(data) > 16<<20 {
		return nil, "", errImage
	}
	// Bound pixel allocation before decoding, then reject truncated image data.
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || format != "png" && format != "jpeg" || cfg.Width > 4096 || cfg.Height > 4096 || cfg.Width*cfg.Height > 8<<20 {
		return nil, "", errImage
	}
	if _, _, err := image.Decode(bytes.NewReader(data)); err != nil {
		return nil, "", errImage
	}
	return data, "image/" + format, nil
}
