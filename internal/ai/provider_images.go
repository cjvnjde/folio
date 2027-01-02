package ai

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/textproto"
)

var errImage = errors.New("The AI endpoint did not return a valid image. Choose a model that returns base64 PNG or JPEG images.")

// generateImageDirect calls OpenAI-compatible /images/generations, /images/edits,
// and OpenRouter's /images input_references fallback directly through the provider's
// hardened client (used where Bifrost's OpenRouter provider lacks image support or
// where OpenAI-compatible proxies fall back from 404 /images/edits to /images).
func (p *bifrostProvider) generateImageDirect(ctx context.Context, model, prompt string, source *picture) (picture, error) {
	var res *http.Response
	var err error
	if source != nil {
		res, err = p.editImageDirect(ctx, model, prompt, *source)
		if err != nil {
			err = fmt.Errorf("Image edit failed. Check that the provider and model can edit images. %w", err)
		}
	} else {
		res, err = p.postDirect(ctx, "/images/generations", "application/json", struct {
			Model  string `json:"model"`
			Prompt string `json:"prompt"`
		}{model, prompt})
	}
	if err != nil {
		return picture{}, err
	}
	// Decode exactly one inline image. Never follow a provider-supplied URL.
	var out struct {
		Data [1]struct {
			Image []byte `json:"b64_json"`
		} `json:"data"`
		Usage jsontext.Value `json:"usage"`
		Error *struct{}      `json:"error"`
	}
	if readJSON(res, 24<<20, &out) != nil || out.Error != nil {
		return picture{}, errImage
	}
	data := out.Data[0].Image
	if len(data) == 0 || len(data) > maxImageBytes {
		return picture{}, errImage
	}
	if source != nil && bytes.Equal(source.data, data) {
		return picture{}, errors.New("The image model returned the original file unchanged. Try another instruction or image model.")
	}
	result, ok := parsePicture(data)
	if !ok {
		return picture{}, errImage
	}
	result.used = tally(out.Usage)
	return result, nil
}

// Never forward the vault ID, hash, filename or surrounding Markdown.
func (p *bifrostProvider) editImageDirect(ctx context.Context, model, prompt string, source picture) (*http.Response, error) {
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	if form.WriteField("model", model) != nil || form.WriteField("prompt", prompt) != nil {
		return nil, errProvider
	}
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="image"; filename="source.` + source.extension() + `"`},
		"Content-Type":        {source.mediaType},
	})
	if err != nil {
		return nil, errProvider
	}
	if _, err = part.Write(source.data); err != nil || form.Close() != nil {
		return nil, errProvider
	}
	res, err := p.postFormDirect(ctx, "/images/edits", form.FormDataContentType(), buf.Bytes())
	if !refused(err, http.StatusNotFound) {
		return res, err
	}
	// OpenRouter has no /images/edits and takes the picture as a reference. Do
	// not send that to /images/generations: a provider that ignores the unknown
	// field there would return an unrelated picture.
	return p.postDirect(ctx, "/images", "application/json", struct {
		Model      string        `json:"model"`
		Prompt     string        `json:"prompt"`
		References []contentPart `json:"input_references"`
	}{model, prompt, []contentPart{imagePart(source.mediaType, source.data)}})
}
