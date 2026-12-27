package vault

import (
	"bytes"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"path"
	"strings"
)

// An edited picture has the ID of the file that it was made of in it, so that its crop
// and its marks can be changed later. web/src/editor/drawing/drawingFile.ts writes that.
// The original is in use as long as the edited picture is, although no note mentions it.

const (
	editsName = "folio-annotations"
	maxEdits  = 32 << 20
)

// canBeEdited tells whether a file can be a picture with edits in it.
func canBeEdited(p string) bool {
	switch strings.ToLower(path.Ext(p)) {
	case ".png", ".jpg", ".jpeg":
		return true
	}
	return false
}

// originalOf returns the ID of the picture that an edited one was made of, or "".
func (s *Store) originalOf(digest string) (string, error) {
	file, err := s.blobs.Open(digest)
	if err != nil {
		return "", err
	}
	defer file.Close()
	data, err := edits(file)
	if err != nil {
		return "", err
	}
	var saved struct{ Original struct{ ID string } }
	if json.Unmarshal(data, &saved) != nil {
		return "", nil
	}
	id := saved.Original.ID
	if id == "" || s.items[id] != nil {
		return id, nil
	}
	// The device can have uploaded a file that was there already. See reuseUpload.
	err = s.db.QueryRow(`SELECT canonical FROM vault_upload_aliases WHERE provisional=?`, id).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// edits reads what the app keeps in a picture, and nothing of the picture itself. A file
// that ends too early has none.
func edits(file io.ReadSeeker) (data []byte, err error) {
	var start [8]byte
	if _, err = io.ReadFull(file, start[:]); err == nil {
		if string(start[:]) == "\x89PNG\r\n\x1a\n" {
			data, err = pngEdits(file)
		} else if start[0] == 0xff && start[1] == 0xd8 {
			data, err = jpegEdits(file)
		}
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return nil, nil
	}
	return data, err
}

// In a PNG, they are a text chunk of their own.
func pngEdits(file io.ReadSeeker) ([]byte, error) {
	for {
		var head [8]byte
		if _, err := io.ReadFull(file, head[:]); err != nil {
			return nil, err
		}
		size, sum := int64(binary.BigEndian.Uint32(head[:])), int64(4)
		if string(head[4:]) == "iTXt" && size <= maxEdits {
			text := make([]byte, size)
			if _, err := io.ReadFull(file, text); err != nil {
				return nil, err
			}
			// After the name: the compression, and an empty language and translation.
			if data, ok := bytes.CutPrefix(text, []byte(editsName+"\x00\x00\x00\x00\x00")); ok {
				return data, nil
			}
			size = 0
		}
		if _, err := file.Seek(size+sum, io.SeekCurrent); err != nil {
			return nil, err
		}
	}
}

// In a JPEG, they are comments, because each has room for 64 KB only.
func jpegEdits(file io.ReadSeeker) (data []byte, err error) {
	if _, err = file.Seek(2, io.SeekStart); err != nil {
		return nil, err
	}
	for len(data) <= maxEdits {
		var head [4]byte
		if _, err = io.ReadFull(file, head[:]); err != nil {
			return nil, err
		}
		size := int64(binary.BigEndian.Uint16(head[2:])) - 2
		// The picture itself begins, or this is no JPEG.
		if head[0] != 0xff || head[1] == 0xda || head[1] == 0xd9 || size < 0 {
			break
		}
		if head[1] != 0xfe {
			if _, err = file.Seek(size, io.SeekCurrent); err != nil {
				return nil, err
			}
			continue
		}
		text := make([]byte, size)
		if _, err = io.ReadFull(file, text); err != nil {
			return nil, err
		}
		if part, ok := bytes.CutPrefix(text, []byte(editsName+":")); ok {
			data = append(data, part...)
		}
	}
	return data, nil
}
