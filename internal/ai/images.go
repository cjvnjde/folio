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
	"os"
	"slices"
	"strings"
)

func (c *config) configureImages() error {
	c.ImageModel = strings.TrimSpace(os.Getenv("AI_IMAGE_MODEL"))
	if raw := os.Getenv("AI_IMAGE_MODELS"); raw != "" {
		invalid := errors.New(`AI_IMAGE_MODELS must be a JSON array of distinct nonempty model names, e.g. ["gpt-image-2.5-flare"]`)
		if json.Unmarshal([]byte(raw), &c.ImageModels) != nil || c.ImageModels == nil {
			return invalid
		}
		for i, model := range c.ImageModels {
			if model == "" || strings.TrimSpace(model) != model || slices.Contains(c.ImageModels[:i], model) {
				return invalid
			}
		}
		if c.ImageModel == "" && len(c.ImageModels) > 0 {
			c.ImageModel = c.ImageModels[0]
		}
	} else if c.Configured && c.ImageModel == "" {
		c.ImageModel = "gpt-image-2.5-flare"
	}
	if c.ImageModel != "" && !slices.Contains(c.ImageModels, c.ImageModel) {
		c.ImageModels = append(c.ImageModels, c.ImageModel)
	}
	return nil
}

type imageRequest struct {
	Model  string `json:"model"`
	Prompt string `json:"prompt"`
}

func (s *Service) image(w http.ResponseWriter, r *http.Request) {
	if !s.config.Configured || s.config.ImageModel == "" {
		fail(w, 503, "Image generation is not configured.")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		fail(w, 413, "Image request is too large.")
		return
	}
	var q imageRequest
	if json.Unmarshal(body, &q, json.RejectUnknownMembers(true)) != nil || strings.TrimSpace(q.Prompt) == "" || len(q.Prompt) > 8192 || strings.ContainsRune(q.Prompt, 0) {
		fail(w, 400, "Enter an image prompt of up to 8,192 bytes.")
		return
	}
	if q.Model == "" {
		q.Model = s.config.ImageModel
	}
	if !slices.Contains(s.config.ImageModels, q.Model) {
		fail(w, 400, "Choose an available image model.")
		return
	}

	s.mu.Lock()
	if status, message := s.capacity(); status != 0 {
		s.mu.Unlock()
		fail(w, status, message)
		return
	}
	// Unlike streamed chat, an image request ends with its client connection.
	ctx, cancel := context.WithCancel(r.Context())
	job := &run{cancel: cancel}
	s.active[job] = struct{}{}
	s.workers.Add(1)
	s.mu.Unlock()

	data, mediaType, err := s.provider.generateImage(ctx, q)
	cancel()
	s.mu.Lock()
	delete(s.active, job)
	s.mu.Unlock()
	s.workers.Done()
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
