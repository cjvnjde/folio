package ai

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"io"
	"math/rand/v2"
	"net/http"
	"strings"
	"testing"
)

// photo stores a picture with a black top left corner, a white top right corner
// and noise below, the way a camera held in this orientation does.
func photo(t *testing.T, orientation, width, height int, order binary.AppendByteOrder) []byte {
	t.Helper()
	noise := rand.New(rand.NewPCG(1, 2))
	shown := image.NewRGBA(image.Rect(0, 0, width, height))
	for i := range shown.Pix {
		shown.Pix[i] = byte(noise.Uint32())
	}
	draw.Draw(shown, image.Rect(0, 0, width/2, height/4), image.Black, image.Point{}, draw.Src)
	draw.Draw(shown, image.Rect(width/2, 0, width, height/4), image.White, image.Point{}, draw.Src)
	stored := image.NewRGBA(image.Rect(0, 0, width, height))
	if orientation >= 5 {
		stored = image.NewRGBA(image.Rect(0, 0, height, width))
	}
	for y := range height {
		for x := range width {
			// The Exif standard names the shown side of the first stored row and column.
			right, bottom := width-1-x, height-1-y
			at := map[int]image.Point{
				1: {X: x, Y: y}, 2: {X: right, Y: y}, 3: {X: right, Y: bottom}, 4: {X: x, Y: bottom},
				5: {X: y, Y: x}, 6: {X: y, Y: right}, 7: {X: bottom, Y: right}, 8: {X: bottom, Y: x},
			}[orientation]
			stored.Set(at.X, at.Y, shown.At(x, y))
		}
	}
	var body bytes.Buffer
	if err := jpeg.Encode(&body, stored, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	tiff := []byte("MM")
	if order == binary.AppendByteOrder(binary.LittleEndian) {
		tiff = []byte("II")
	}
	tiff = order.AppendUint16(tiff, 42)
	tiff = order.AppendUint32(tiff, 8)
	tiff = order.AppendUint16(tiff, 2)
	for _, tag := range []uint16{0x010f, 0x0112} {
		tiff = order.AppendUint16(tiff, tag)
		tiff = order.AppendUint16(tiff, 3)
		tiff = order.AppendUint32(tiff, 1)
		tiff = order.AppendUint16(tiff, uint16(orientation))
		tiff = order.AppendUint16(tiff, 0)
	}
	exif := append([]byte("Exif\x00\x00"), tiff...)
	data := []byte{0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xe1}
	data = binary.BigEndian.AppendUint16(data, uint16(len(exif)+2))
	return append(append(data, exif...), body.Bytes()[2:]...)
}

func checkUpright(t *testing.T, img image.Image, want image.Point) {
	t.Helper()
	if size := img.Bounds().Size(); size != want {
		t.Errorf("shown as %v, want %v", size, want)
		return
	}
	light := func(x, y int) uint8 { return color.GrayModel.Convert(img.At(x, y)).(color.Gray).Y }
	if left, right := light(want.X/4, want.Y/8), light(want.X*3/4, want.Y/8); left > 30 || right < 225 {
		t.Errorf("the top of the photo is elsewhere: %d, %d", left, right)
	}
}

func TestPreviewShowsPhotosUpright(t *testing.T) {
	_, store, _ := fixture(t, nil)
	data := photo(t, 6, 1800, 2700, binary.BigEndian)
	if len(data) <= 2<<20 {
		t.Fatal("the photo fits without a preview")
	}
	addAsset(t, store, "photo", "Photo.jpg", data)
	entry, _ := store.Lookup("photo")
	preview, err := imagePreview(store, entry)
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(preview))
	if err != nil {
		t.Fatal(err)
	}
	checkUpright(t, img, image.Pt(1066, 1600))
}

func TestImageCommentDescribesThePhotoAsShown(t *testing.T) {
	var sent string
	_, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		sent = string(body)
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"content":"Nice."},"finish_reason":"stop"}]}`)
	})
	addAsset(t, store, "photo", "Photo.jpg", photo(t, 8, 30, 60, binary.BigEndian))
	doc, err := store.Read("photo")
	if err != nil {
		t.Fatal(err)
	}
	call(t, mux, "POST", "/api/ai/image-comment", ImageComment{Prompt: "Thoughts?", Source: ImageSource{ID: "photo", Hash: doc.Hash}}, 200)
	if !strings.Contains(sent, "30 × 60 pixels") {
		t.Error("the size is that of the stored picture")
	}
}

func TestOrientation(t *testing.T) {
	for _, order := range []binary.AppendByteOrder{binary.BigEndian, binary.LittleEndian} {
		for want := 1; want <= 8; want++ {
			data := photo(t, want, 32, 64, order)
			if got := orientation(bytes.NewReader(data)); got != want {
				t.Errorf("%v: got %d, want %d", order, got, want)
			}
			stored, err := jpeg.Decode(bytes.NewReader(data))
			if err != nil {
				t.Fatal(err)
			}
			size := stored.Bounds().Size()
			checkUpright(t, upright(stored, want, size, 64), image.Pt(32, 64))
			checkUpright(t, upright(stored, want, size, 32), image.Pt(16, 32))
			// Cut off anywhere, the tag is missing rather than misread.
			for n := range 70 {
				if got := orientation(bytes.NewReader(data[:n])); got != 1 && got != want {
					t.Errorf("%d bytes: got %d", n, got)
				}
			}
		}
	}
}
