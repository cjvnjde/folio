package ai

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
)

var errImage = errors.New("The AI endpoint did not return a valid image. Choose a model that returns base64 PNG or JPEG images.")

func (p *openAI) generateImage(ctx context.Context, q ImageRequest) ([]byte, string, error) {
	var res *http.Response
	var err error
	if q.Source != nil {
		res, err = p.editImage(ctx, q)
		if err != nil {
			return nil, "", fmt.Errorf("Image edit failed. Check that the provider and model can edit images. %w", err)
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

// Never forward the vault ID, hash, filename or surrounding Markdown.
func (p *openAI) editImage(ctx context.Context, q ImageRequest) (*http.Response, error) {
	src := q.Source
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	if form.WriteField("model", q.Model) != nil || form.WriteField("prompt", q.Prompt) != nil {
		return nil, errProvider
	}
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="image"; filename="source.` + src.format + `"`},
		"Content-Type":        {"image/" + src.format},
	})
	if err != nil {
		return nil, errProvider
	}
	if _, err = part.Write(src.data); err != nil || form.Close() != nil {
		return nil, errProvider
	}
	res, err := p.postBody(ctx, "/images/edits", "application/json", form.FormDataContentType(), &buf)
	if !errors.Is(err, statusError(http.StatusNotFound)) {
		return res, err
	}
	// OpenRouter has no /images/edits and takes the picture as a reference. Do
	// not send that to /images/generations: a provider that ignores the unknown
	// field there would return an unrelated picture.
	type reference struct {
		Type string            `json:"type"`
		URL  map[string]string `json:"image_url"`
	}
	return p.post(ctx, "/images", "application/json", struct {
		Model      string      `json:"model"`
		Prompt     string      `json:"prompt"`
		References []reference `json:"input_references"`
	}{q.Model, q.Prompt, []reference{{"image_url", map[string]string{"url": dataURL("image/"+src.format, src.data)}}}})
}
