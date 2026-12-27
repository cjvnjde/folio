package tools

import (
	"bufio"
	"encoding/binary"
	"image"
	"io"
	"math"
	"strings"

	"golang.org/x/image/draw"
	"golang.org/x/image/math/f64"

	"folio/internal/pdf"
)

// Orientation tells how a picture is stored compared to how it is shown: the
// value of the Exif tag, 1 to 8, where 1 is upright. Phones store portrait
// photos on their side, and image.Decode ignores the tag. Only a JPEG has it.
func Orientation(picture io.Reader) int {
	const upright = 1
	r := bufio.NewReader(picture)
	var start [2]byte
	if _, err := io.ReadFull(r, start[:]); err != nil || start != [2]byte{0xff, 0xd8} {
		return upright
	}
	// Segments are a marker, their size with these two bytes, and the data.
	for {
		var head [4]byte
		if _, err := io.ReadFull(r, head[:]); err != nil || head[0] != 0xff || head[1] == 0xda {
			return upright
		}
		size := int(binary.BigEndian.Uint16(head[2:])) - 2
		if size < 0 {
			return upright
		}
		if head[1] != 0xe1 {
			if _, err := r.Discard(size); err != nil {
				return upright
			}
			continue
		}
		data := make([]byte, size)
		if _, err := io.ReadFull(r, data); err != nil {
			return upright
		}
		if tiff, ok := strings.CutPrefix(string(data), "Exif\x00\x00"); ok {
			return tiffOrientation([]byte(tiff))
		}
	}
}

func tiffOrientation(tiff []byte) int {
	const upright = 1
	if len(tiff) < 8 {
		return upright
	}
	var order binary.ByteOrder = binary.BigEndian
	if string(tiff[:2]) == "II" {
		order = binary.LittleEndian
	}
	at := int64(order.Uint32(tiff[4:]))
	if at > int64(len(tiff))-2 {
		return upright
	}
	entries := tiff[at+2:]
	for range order.Uint16(tiff[at:]) {
		if len(entries) < 12 {
			break
		}
		if order.Uint16(entries) == 0x0112 {
			if value := int(order.Uint16(entries[8:])); value >= 1 && value <= 8 {
				return value
			}
			break
		}
		entries = entries[12:]
	}
	return upright
}

// upright draws a stored picture of this size the way it is shown, on a background
// and with its longer side reduced to at most limit pixels.
func upright(stored image.Image, orientation int, size image.Point, limit int, background image.Image, how draw.Transformer) *image.RGBA {
	return uprightArea(stored, orientation, size, pdf.Area{Width: 100, Height: 100}, limit, background, how)
}

// uprightArea does the same with an area of what is shown.
func uprightArea(stored image.Image, orientation int, size image.Point, area pdf.Area, limit int, background image.Image, how draw.Transformer) *image.RGBA {
	w, h := float64(size.X), float64(size.Y)
	matrix := f64.Aff3{1, 0, 0, 0, 1, 0}
	switch orientation {
	case 2:
		matrix = f64.Aff3{-1, 0, w, 0, 1, 0}
	case 3:
		matrix = f64.Aff3{-1, 0, w, 0, -1, h}
	case 4:
		matrix = f64.Aff3{1, 0, 0, 0, -1, h}
	case 5:
		matrix = f64.Aff3{0, 1, 0, 1, 0, 0}
	case 6:
		matrix = f64.Aff3{0, -1, h, 1, 0, 0}
	case 7:
		matrix = f64.Aff3{0, -1, h, -1, 0, w}
	case 8:
		matrix = f64.Aff3{0, 1, 0, -1, 0, w}
	}
	if orientation >= 5 {
		size.X, size.Y = size.Y, size.X
	}
	left, top := int(area.X*float64(size.X)/100), int(area.Y*float64(size.Y)/100)
	size.X, size.Y = max(1, int(math.Round(area.Width*float64(size.X)/100))), max(1, int(math.Round(area.Height*float64(size.Y)/100)))
	longest := max(size.X, size.Y, limit)
	matrix[2], matrix[5] = matrix[2]-float64(left), matrix[5]-float64(top)
	for i := range matrix {
		matrix[i] *= float64(limit) / float64(longest)
	}
	shown := image.NewRGBA(image.Rect(0, 0, max(1, size.X*limit/longest), max(1, size.Y*limit/longest)))
	draw.Draw(shown, shown.Bounds(), background, image.Point{}, draw.Src)
	how.Transform(shown, matrix, stored, stored.Bounds(), draw.Over, nil)
	return shown
}
