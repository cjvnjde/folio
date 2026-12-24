package ai

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"
)

var (
	errTranscript = errors.New("The AI endpoint did not return a transcript. Choose another voice model in Settings.")
	errRefused    = errors.New("The voice model could not read this recording. Choose another one in Settings, or try again.")
)

// transcribe gives the words that are spoken in a sound. The provider finds out
// the language by itself, also when it changes in between.
func (p *openAI) transcribe(ctx context.Context, model string, audio sound) (string, error) {
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	if form.WriteField("model", model) != nil || form.WriteField("response_format", "json") != nil {
		return "", errProvider
	}
	// Never forward the name of the file: it can say what the note is about.
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="file"; filename="audio.` + audio.format + `"`},
		"Content-Type":        {soundTypes[audio.format]},
	})
	if err != nil {
		return "", errProvider
	}
	if _, err = part.Write(audio.data); err != nil || form.Close() != nil {
		return "", errProvider
	}
	res, err := p.postBody(ctx, "/audio/transcriptions", "application/json", form.FormDataContentType(), &buf)
	if errors.Is(err, statusError(http.StatusBadRequest)) {
		return "", errRefused
	}
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	var out struct {
		Text  *string   `json:"text"`
		Error *struct{} `json:"error"`
	}
	body := &io.LimitedReader{R: res.Body, N: (4 << 20) + 1}
	if json.UnmarshalRead(body, &out) != nil || body.N == 0 || out.Error != nil || out.Text == nil {
		return "", errTranscript
	}
	// A note can't have a NUL.
	return strings.TrimSpace(strings.ReplaceAll(*out.Text, "\x00", "")), nil
}
