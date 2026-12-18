package ai

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"slices"
	"strings"

	"folio/internal/vault"
)

type imageSource struct {
	ID     string `json:"id"`
	Hash   string `json:"hash"`
	data   []byte
	format string
}

type imageRequest struct {
	Source *imageSource `json:"source,omitempty"`
	Model  string       `json:"model"`
	Prompt string       `json:"prompt"`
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
	defer done()
	if src := q.Source; src != nil {
		if !vault.ValidID(src.ID) || src.Hash == "" {
			fail(w, 400, "Choose a saved image to edit.")
			return
		}
		file, entry, err := s.docs.Asset(src.ID)
		if err != nil {
			fail(w, 400, "The original image is unavailable.")
			return
		}
		defer file.Close()
		if entry.Hash != src.Hash {
			fail(w, 409, "The image changed. Open the current image and try again.")
			return
		}
		src.data, err = io.ReadAll(io.LimitReader(file, (16<<20)+1))
		if err != nil || len(src.data) > 16<<20 {
			fail(w, 400, "Choose an image up to 16 MiB.")
			return
		}
		src.format = imageFormat(src.data)
		if src.format == "" {
			fail(w, 400, "Choose a PNG or JPEG within the image size limits.")
			return
		}
	}
	data, mediaType, err := s.provider.generateImage(ctx, q)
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
	var res *http.Response
	var err error
	if src := q.Source; src != nil {
		var buf bytes.Buffer
		form := multipart.NewWriter(&buf)
		// Never forward the vault ID, hash, filename or surrounding Markdown.
		if form.WriteField("model", q.Model) != nil || form.WriteField("prompt", q.Prompt) != nil {
			return nil, "", errProvider
		}
		part, errPart := form.CreatePart(textproto.MIMEHeader{
			"Content-Disposition": {`form-data; name="image"; filename="source.` + src.format + `"`},
			"Content-Type":        {"image/" + src.format},
		})
		if errPart != nil {
			return nil, "", errProvider
		}
		if _, err = part.Write(src.data); err != nil || form.Close() != nil {
			return nil, "", errProvider
		}
		res, err = p.postBody(ctx, "/images/edits", "application/json", form.FormDataContentType(), &buf)
		if err != nil {
			return nil, "", fmt.Errorf("Image edit failed. Check that the provider and model support /images/edits. %w", err)
		}
	} else {
		res, err = p.post(ctx, "/images/generations", "application/json", q)
	}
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
	if q.Source != nil && bytes.Equal(q.Source.data, data) {
		return nil, "", errors.New("The image model returned the original file unchanged. Try another instruction or image model.")
	}
	format := imageFormat(data)
	if format == "" {
		return nil, "", errImage
	}
	return data, "image/" + format, nil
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
