package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"path"
	"strings"
	"unicode/utf8"

	"folio/internal/merge"
	"folio/internal/sheet"
)

// validNote tells whether something can be the text of a note. Text files are merged under
// the same limits.
func validNote(text string) bool {
	return len(text) <= MaxNoteBytes && utf8.ValidString(text) && !strings.ContainsRune(text, 0)
}

// textBase returns the text that the client started from, or ErrNotFound.
func (w *work) textBase() (string, error) {
	if w.b.Base == "" {
		return "", ErrNotFound
	}
	b, err := w.s.blobs.ReadFile(w.b.Base)
	if errors.Is(err, fs.ErrNotExist) {
		return "", ErrNotFound
	}
	return string(b), err
}

// combine merges an edit into a note and keeps what lost in the history. The threads
// stay with their passages.
func (w *work) combine(h *item, base, incoming string) error {
	var state merge.State
	if len(h.State) > 0 {
		if err := json.Unmarshal(h.State, &state); err != nil {
			return err
		}
	}
	old := h.Text
	text, next, summary := merge.Combine(base, old, incoming, state, h.ContentAt, w.stamp)
	if !validNote(text) {
		return reject("merged note exceeds size limit")
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return err
	}
	h.State = raw
	if text != old || base == old {
		h.ContentAt = w.stamp
	}
	if summary != "" {
		w.explain(h.ID, summary)
		if text != incoming {
			w.alternative[h.ID] = w.b.Submitted
		} else if text != old {
			w.alternative[h.ID] = h.Hash
		}
	}
	h.Text = text
	if text != old {
		mapThreads(h, old)
	}
	return nil
}

// replaceText merges the text that a client sent with the changes it hadn't seen.
func (w *work) replaceText(h *item, o Operation) error {
	if h.Kind != KindNote || !validNote(o.Text) {
		return reject("expected a UTF-8 note of at most 4 MiB")
	}
	submitted, err := w.s.saveText(o.Text)
	if err != nil {
		return err
	}
	w.b.Submitted = submitted
	if ValidPath(o.Path) {
		w.b.SubmittedPath = o.Path
	}
	base, err := w.textBase()
	if errors.Is(err, ErrNotFound) {
		w.explain(h.ID, "missing trusted base: compared whole versions by edit time")
		if !merge.Later(w.stamp, h.ContentAt) {
			w.alternative[h.ID] = submitted
			return nil
		}
		w.alternative[h.ID] = h.Hash
		base = h.Text
	} else if err != nil {
		return err
	}
	base, incoming, err := w.repairOffline(h, base, o.Text)
	if err != nil {
		return err
	}
	if err = w.combine(h, base, incoming); err != nil {
		return err
	}
	if h.Text != o.Text && w.alternative[h.ID] == "" {
		w.alternative[h.ID] = submitted
	}
	return nil
}

// replaceAsset takes the new content of an attachment, and the history keeps what
// lost against it. Canvases and text files can be merged. Of anything else, the
// later version wins.
func (w *work) replaceAsset(h *item, data []byte) error {
	if h.Kind != KindAsset {
		return reject("not an attachment")
	}
	digest := hash(data)
	if err := w.s.saveBlob(digest, bytes.NewReader(data)); err != nil {
		return err
	}
	w.b.Submitted = digest
	at := w.stamp
	if w.origin != nil && w.origin.Hash != h.Hash && digest != h.Hash {
		later := w.wins(h.ContentAt, w.origin.ContentAt)
		if !later {
			at = h.ContentAt
		}
		merged, summary, err := w.combineFiles(h, data, later)
		if err != nil {
			return err
		}
		w.alternative[h.ID] = h.Hash
		if merged == nil {
			summary = "concurrent attachment versions retained"
		} else if result := hash(merged); result != digest {
			w.alternative[h.ID] = digest
			data, digest = merged, result
			if err = w.s.saveBlob(digest, bytes.NewReader(data)); err != nil {
				return err
			}
		}
		w.explain(h.ID, summary)
		if merged == nil && !later {
			w.alternative[h.ID] = digest
			return nil
		}
	}
	h.Hash = digest
	h.Size = int64(len(data))
	h.ContentAt = at
	return nil
}

// combineFiles merges a new version of a canvas, sheet or text file with the changes that
// the client hadn't seen. It returns nil for other files, and without the version
// that the client started from.
func (w *work) combineFiles(h *item, data []byte, later bool) (merged []byte, summary string, err error) {
	canvas := strings.EqualFold(path.Ext(h.Path), ".excalidraw")
	if !canvas && !TextPath(h.Path) || w.b.Base == "" {
		return nil, "", nil
	}
	var versions [2][]byte
	for i, digest := range []string{w.b.Base, h.Hash} {
		// A file of any size can be in the folder. Text merges only up to the size
		// of a note, so a longer version is not worth reading.
		if !canvas {
			if info, err := w.s.blobs.Lstat(digest); err == nil && info.Size() > MaxNoteBytes {
				return nil, "", nil
			}
		}
		versions[i], err = w.s.blobs.ReadFile(digest)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, "", nil
		} else if err != nil {
			return nil, "", err
		}
	}
	if canvas {
		merged, summary = merge.Canvas(versions[0], versions[1], data, later)
		return merged, summary, nil
	}
	if sheet.Is(h.Path) {
		merged, summary = sheet.Merge(versions[0], versions[1], data, later)
		return merged, summary, nil
	}
	base, current, incoming := string(versions[0]), string(versions[1]), string(data)
	if !validNote(base) || !validNote(current) || !validNote(incoming) {
		return nil, "", nil
	}
	text, _, summary := merge.Combine(base, current, incoming, merge.State{}, h.ContentAt, w.stamp)
	return []byte(text), summary, nil
}
