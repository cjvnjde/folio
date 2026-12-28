// Package picture reads what a picture file says about itself, without decoding the picture.
package picture

import (
	"bufio"
	"encoding/binary"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"path"
	"strings"

	_ "golang.org/x/image/webp"
)

// Sized tells whether a file with this name can be a picture whose size Size reads.
func Sized(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return true
	}
	return false
}

// Size is how large a picture is shown in pixels, or zero if the file is no picture. It
// reads only the start of the file.
func Size(file io.ReadSeeker) image.Point {
	cfg, _, err := image.DecodeConfig(file)
	if err != nil || cfg.Width < 1 || cfg.Height < 1 {
		return image.Point{}
	}
	if _, err = file.Seek(0, io.SeekStart); err != nil {
		return image.Point{}
	}
	if Orientation(file) >= 5 {
		return image.Pt(cfg.Height, cfg.Width)
	}
	return image.Pt(cfg.Width, cfg.Height)
}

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
