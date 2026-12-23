package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"strings"
	"unicode/utf8"

	"folio/internal/merge"
)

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

// combine merges an edit into a note and keeps what lost in the history.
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

// replaceAsset takes the new content of an attachment. Nothing can merge two
// versions, so the later one wins and the history keeps the other.
func (w *work) replaceAsset(h *item, data []byte) error {
	if h.Kind != KindAsset {
		return reject("not an attachment")
	}
	digest := hash(data)
	if err := w.s.saveBlob(digest, bytes.NewReader(data)); err != nil {
		return err
	}
	w.b.Submitted = digest
	if w.origin != nil && w.origin.Hash != h.Hash && digest != h.Hash {
		w.explain(h.ID, "concurrent attachment versions retained")
		if !w.wins(h.ContentAt, w.origin.ContentAt) {
			w.alternative[h.ID] = digest
			return nil
		}
		w.alternative[h.ID] = h.Hash
	}
	h.Hash = digest
	h.Size = int64(len(data))
	h.ContentAt = w.stamp
	return nil
}
