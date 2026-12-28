package picture

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"image"
	"image/color/palette"
	"image/gif"
	"image/jpeg"
	"image/png"
	"testing"
)

// turned is a JPEG of 30 × 20 pixels that a camera held in this orientation stored.
func turned(t *testing.T, orientation uint16) []byte {
	t.Helper()
	var file bytes.Buffer
	if err := jpeg.Encode(&file, image.NewGray(image.Rect(0, 0, 30, 20)), nil); err != nil {
		t.Fatal(err)
	}
	exif := []byte("Exif\x00\x00MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01")
	exif = binary.BigEndian.AppendUint16(exif, orientation)
	exif = append(exif, 0, 0)
	head := binary.BigEndian.AppendUint16([]byte{0xff, 0xd8, 0xff, 0xe1}, uint16(len(exif)+2))
	return append(append(head, exif...), file.Bytes()[2:]...)
}

func TestSize(t *testing.T) {
	shown := image.Rect(0, 0, 30, 20)
	var asPNG, asGIF bytes.Buffer
	if err := png.Encode(&asPNG, image.NewGray(shown)); err != nil {
		t.Fatal(err)
	}
	if err := gif.Encode(&asGIF, image.NewPaletted(shown, palette.WebSafe), nil); err != nil {
		t.Fatal(err)
	}
	// One pixel, lossless.
	asWebP, err := base64.StdEncoding.DecodeString("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==")
	if err != nil {
		t.Fatal(err)
	}
	for name, test := range map[string]struct {
		file []byte
		want image.Point
	}{
		"png":                {asPNG.Bytes(), image.Pt(30, 20)},
		"gif":                {asGIF.Bytes(), image.Pt(30, 20)},
		"webp":               {asWebP, image.Pt(1, 1)},
		"jpeg":               {turned(t, 1), image.Pt(30, 20)},
		"upside down":        {turned(t, 3), image.Pt(30, 20)},
		"on its side":        {turned(t, 6), image.Pt(20, 30)},
		"only the start":     {asPNG.Bytes()[:40], image.Pt(30, 20)},
		"cut off too early":  {asPNG.Bytes()[:20], image.Point{}},
		"text":               {[]byte("no picture"), image.Point{}},
		"nothing":            {nil, image.Point{}},
		"svg, not in pixels": {[]byte(`<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>`), image.Point{}},
	} {
		t.Run(name, func(t *testing.T) {
			if got := Size(bytes.NewReader(test.file)); got != test.want {
				t.Errorf("got %v, want %v", got, test.want)
			}
		})
	}
}

func TestSized(t *testing.T) {
	for name, want := range map[string]bool{
		"a.png": true, "Trips/Photo.JPG": true, "a.jpeg": true, "a.gif": true, "a.webp": true,
		"a.svg": false, "a.pdf": false, "png": false, "": false,
	} {
		if got := Sized(name); got != want {
			t.Errorf("%q: got %v", name, got)
		}
	}
}
