package tools

import (
	"bytes"
	"context"
	"image"
	"io"
	"mime"
	"net/http"
	"strings"

	"folio/internal/picture"
)

// The largest picture or sound of the web that can become a file.
const maxSaved = 8 << 20

// The extension of a sound for its type. Sites have several names for the same.
var soundFiles = map[string]string{
	"audio/mpeg": "mp3", "audio/mp3": "mp3",
	"audio/mp4": "m4a", "audio/m4a": "m4a", "audio/x-m4a": "m4a",
	"audio/aac": "aac", "audio/aacp": "aac",
	"audio/wav": "wav", "audio/wave": "wav", "audio/x-wav": "wav", "audio/vnd.wave": "wav",
	"audio/ogg": "ogg", "application/ogg": "ogg", "audio/opus": "ogg",
	"audio/flac": "flac", "audio/x-flac": "flac",
}

// File gets a picture or a sound of the public web, with the extension for its content.
func (a *WebAccess) File(ctx context.Context, address string) ([]byte, string, error) {
	res, err := a.get(ctx, address, "image/*, audio/*, */*;q=0.1")
	if err != nil {
		if _, ok := AsProblem(err); !ok {
			err = errSource
		}
		return nil, "", err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxSaved+1))
	if err != nil {
		return nil, "", errSource
	}
	if len(data) > maxSaved {
		return nil, "", problem("too_large", "The file is larger than 8 MiB.")
	}
	extension := extensionOf(data, res.Header.Get("Content-Type"))
	if extension == "" {
		return nil, "", problem("unsupported", "This is no picture or sound that Folio can show.")
	}
	return data, extension, nil
}

// extensionOf looks at the content. What the site says counts only for a sound that has
// nothing at its start to know it by, and never for text.
func extensionOf(data []byte, contentType string) string {
	kind := http.DetectContentType(data)
	if strings.HasPrefix(kind, "image/") && picture.Size(bytes.NewReader(data)) != (image.Point{}) {
		return strings.TrimPrefix(kind, "image/")
	}
	if kind == "application/octet-stream" || kind == "video/mp4" {
		kind, _, _ = mime.ParseMediaType(contentType)
	}
	return soundFiles[kind]
}
