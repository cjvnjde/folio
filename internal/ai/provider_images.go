package ai

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
)

var errImage = errors.New("The AI endpoint did not return a valid image. Choose a model that returns base64 PNG or JPEG images.")

// generateImage makes a new picture, or a changed copy of a source.
func (p *openAI) generateImage(ctx context.Context, model, prompt string, source *picture) (picture, error) {
	var res *http.Response
	var err error
	if source != nil {
		res, err = p.editImage(ctx, model, prompt, *source)
		if err != nil {
			err = fmt.Errorf("Image edit failed. Check that the provider and model can edit images. %w", err)
		}
	} else {
		res, err = p.post(ctx, "/images/generations", "application/json", struct {
			Model  string `json:"model"`
			Prompt string `json:"prompt"`
		}{model, prompt})
	}
	if err != nil {
		return picture{}, err
	}
	defer res.Body.Close()
	// Decode exactly one inline image. Never follow a provider-supplied URL.
	var out struct {
		Data [1]struct {
			Image []byte `json:"b64_json"`
		} `json:"data"`
		Usage jsontext.Value `json:"usage"`
		Error *struct{}      `json:"error"`
	}
	body := &io.LimitedReader{R: res.Body, N: (24 << 20) + 1}
	if json.UnmarshalRead(body, &out) != nil || body.N == 0 || out.Error != nil {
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
func (p *openAI) editImage(ctx context.Context, model, prompt string, source picture) (*http.Response, error) {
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
	res, err := p.postBody(ctx, "/images/edits", "application/json", form.FormDataContentType(), &buf)
	if !refused(err, http.StatusNotFound) {
		return res, err
	}
	// OpenRouter has no /images/edits and takes the picture as a reference. Do
	// not send that to /images/generations: a provider that ignores the unknown
	// field there would return an unrelated picture.
	return p.post(ctx, "/images", "application/json", struct {
		Model      string        `json:"model"`
		Prompt     string        `json:"prompt"`
		References []contentPart `json:"input_references"`
	}{model, prompt, []contentPart{imagePart(source.mediaType, source.data)}})
}
