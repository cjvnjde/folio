package ai

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"strings"
	"testing"
)

// sideways is a picture that a camera stored lying down, with an Exif tag that
// says how to turn it.
func sideways(t *testing.T, width, height int) []byte {
	t.Helper()
	var body bytes.Buffer
	if err := jpeg.Encode(&body, image.NewRGBA(image.Rect(0, 0, height, width)), nil); err != nil {
		t.Fatal(err)
	}
	exif := []byte("Exif\x00\x00MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x08\x00\x00")
	data := binary.BigEndian.AppendUint16([]byte{0xff, 0xd8, 0xff, 0xe1}, uint16(len(exif)+2))
	return append(append(data, exif...), body.Bytes()[2:]...)
}

func TestImageCommentDescribesThePhotoAsShown(t *testing.T) {
	var sent string
	_, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		sent = string(body)
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"content":"Nice."},"finish_reason":"stop"}]}`)
	})
	addAsset(t, store, "photo", "Photo.jpg", sideways(t, 30, 60))
	doc, err := store.Read("photo")
	if err != nil {
		t.Fatal(err)
	}
	call(t, mux, "POST", "/api/ai/image-comment", ImageComment{Prompt: "Thoughts?", Source: ImageSource{ID: "photo", Hash: doc.Hash}}, 200)
	if !strings.Contains(sent, "30 × 60 pixels") {
		t.Error("the size is that of the stored picture")
	}
}
