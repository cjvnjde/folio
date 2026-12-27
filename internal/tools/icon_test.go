package tools

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"

	"golang.org/x/image/draw"
)

// painted is a blue square on a background, as an image model paints an icon.
func painted(t *testing.T, size image.Point, subject image.Rectangle, background image.Image) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rectangle{Max: size})
	draw.Draw(img, img.Rect, background, image.Point{}, draw.Src)
	draw.Draw(img, subject, image.NewUniform(color.RGBA{0, 0, 200, 255}), image.Point{}, draw.Src)
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func icon(t *testing.T, picture []byte, cut bool) image.Image {
	t.Helper()
	data, err := drawIcon(bytes.NewReader(picture), cut)
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	return img
}

func alpha(img image.Image, x, y int) uint32 {
	_, _, _, a := img.At(x, y).RGBA()
	return a >> 8
}

func TestIconsAreSmall(t *testing.T) {
	size, subject := image.Pt(800, 400), image.Rect(300, 100, 500, 300)
	img := icon(t, painted(t, size, subject, image.White), false)
	if img.Bounds().Size() != image.Pt(192, 96) || alpha(img, 0, 0) != 255 {
		t.Error(img.Bounds(), alpha(img, 0, 0))
	}
	// What is transparent stays so.
	if img = icon(t, painted(t, size, subject, image.Transparent), false); alpha(img, 0, 0) != 0 || alpha(img, 96, 48) != 255 {
		t.Error("the background is", alpha(img, 0, 0))
	}
	if img = icon(t, painted(t, image.Pt(20, 20), image.Rect(5, 5, 15, 15), image.White), false); img.Bounds().Size() != image.Pt(20, 20) {
		t.Error("a small picture got larger:", img.Bounds())
	}
	own := painted(t, image.Pt(192, 192), image.Rect(5, 5, 15, 15), image.Transparent)
	if same, err := drawIcon(bytes.NewReader(own), false); err != nil || !bytes.Equal(same, own) {
		t.Error("an icon of the owner became another file:", err)
	}
	if _, err := drawIcon(bytes.NewReader([]byte("<svg/>")), false); err == nil {
		t.Error("made an icon of something else")
	}
}

func TestCutOutLeavesTheSubject(t *testing.T) {
	size, subject := image.Pt(800, 400), image.Rect(300, 100, 500, 300)
	paper := image.NewUniform(color.RGBA{250, 248, 251, 255})
	img := icon(t, painted(t, size, subject, paper), true)
	// The subject fills a square of its own, with a small margin.
	b := img.Bounds()
	if b.Dx() != b.Dy() || b.Dx() < 90 || alpha(img, 0, 0) != 0 || alpha(img, b.Dx()/2, b.Dy()/2) != 255 || alpha(img, b.Dx()/10, b.Dy()/2) != 255 {
		t.Error(b, alpha(img, 0, 0))
	}
	// White inside of the subject is no background.
	inner := image.NewRGBA(image.Rectangle{Max: size})
	decoded, _ := png.Decode(bytes.NewReader(painted(t, size, subject, paper)))
	draw.Draw(inner, inner.Rect, decoded, image.Point{}, draw.Src)
	draw.Draw(inner, image.Rect(350, 150, 450, 250), image.White, image.Point{}, draw.Src)
	var ring bytes.Buffer
	if err := png.Encode(&ring, inner); err != nil {
		t.Fatal(err)
	}
	if img = icon(t, ring.Bytes(), true); alpha(img, b.Dx()/2, b.Dy()/2) != 255 || alpha(img, 0, 0) != 0 {
		t.Error("cut a hole into the subject")
	}
	// A photo has no plain background, and an empty picture no subject.
	photo := image.NewRGBA(image.Rectangle{Max: size})
	for i := range photo.Pix {
		photo.Pix[i] = uint8(i * i / 7)
	}
	for x := range size.X {
		for y := range size.Y {
			photo.Pix[photo.PixOffset(x, y)+3] = 255
		}
	}
	for name, background := range map[string]image.Image{"photo": photo, "empty": image.White} {
		if img = icon(t, painted(t, size, image.Rectangle{}, background), true); img.Bounds().Size() != image.Pt(192, 96) || alpha(img, 0, 0) != 255 {
			t.Errorf("%s: %v", name, img.Bounds())
		}
	}
}
