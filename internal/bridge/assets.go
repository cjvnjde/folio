package bridge

import (
	"encoding/base64"
	"io"
	"net/http"
	"slices"

	"folio/internal/vault"
)

type assetArgs struct {
	noteArgs
	Offset   int64 `json:"offset,omitempty" jsonschema:"Byte offset from nextOffset"`
	Expected int64 `json:"expectedRevision,omitempty" jsonschema:"Pass on subsequent pages to prevent mixing versions"`
}

func (a access) readAsset(in assetArgs) answer {
	entry, ok := a.entry(in.ID)
	if !ok || entry.Deleted || entry.Kind != vault.KindAsset {
		return failure("not_found")
	}
	if in.Expected != 0 && in.Expected != entry.Revision {
		return failure("stale_revision")
	}
	if in.Offset < 0 || in.Offset > entry.Size {
		return failure("invalid_offset")
	}
	f, current, err := a.store.Asset(in.ID)
	if err != nil {
		return failure("not_found")
	}
	defer f.Close()
	if current != entry {
		return failure("stale_revision")
	}
	data := make([]byte, min(512<<10, entry.Size-in.Offset))
	if _, err = io.ReadFull(io.NewSectionReader(f, in.Offset, int64(len(data))), data); err != nil {
		return failure("read_failed")
	}
	out := result{"entry": entry, "dataBase64": base64.StdEncoding.EncodeToString(data)}
	if next := in.Offset + int64(len(data)); next < entry.Size {
		out["nextOffset"] = next
	}
	if in.Offset == 0 {
		if img, ok := viewable(f, entry.Size, data); ok {
			return pictured{out, img}
		}
	}
	return out
}

// Images a model client can display. SVG is text and stays in dataBase64.
var imageTypes = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}

const imageLimit = 4 << 20

type image struct {
	data []byte
	mime string
}

// viewable returns the whole file as image content on the first page, so a
// client can show it even when dataBase64 is paged.
func viewable(f io.ReaderAt, size int64, first []byte) (image, bool) {
	mime := http.DetectContentType(first)
	if size > imageLimit || !slices.Contains(imageTypes, mime) {
		return image{}, false
	}
	data := first
	if int64(len(data)) < size {
		data = make([]byte, size)
		if _, err := io.ReadFull(io.NewSectionReader(f, 0, size), data); err != nil {
			return image{}, false
		}
	}
	return image{data, mime}, true
}
