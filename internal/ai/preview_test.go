package ai

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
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

func TestAPictureHasTheSizeAsShown(t *testing.T) {
	if p, ok := parsePicture(sideways(t, 30, 60)); !ok || p.size != image.Pt(30, 60) {
		t.Error("the size is that of the stored picture", p.size)
	}
}
