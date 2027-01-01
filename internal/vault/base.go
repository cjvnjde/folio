package vault

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path"
	"time"

	"folio/internal/merge"
)

// base finds what the client knew about the entry when it made the change: a
// revision, or its own change before this one.
func (w *work) base(o Operation, h *item) error {
	known, cursor, err := w.s.revision(h.ID, o.BaseRevision)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	if o.ParentOpID == "" {
		w.origin = known
	} else if err = w.parentBase(o, known, &cursor); err != nil {
		return err
	}
	// It can have read the note after it compared the files.
	w.seen = max(w.seen, cursor)
	if w.origin != nil {
		w.b.Base = w.origin.Hash
	} else {
		w.origin = &item{Entry: Entry{Path: h.Path, Kind: h.Kind}}
	}
	if o.BaseText != nil {
		if err = w.checkBaseText(*o.BaseText, o.Source == SourceGit || o.OwnBase); err != nil {
			return err
		}
	}
	w.b.SubmittedPath = w.origin.Path
	w.b.Submitted = w.b.Base
	return nil
}

// parentBase continues from an operation of the same device. When the client
// continued typing before a receipt arrived, it edited its own submission, NOT
// the merged result. Known is the last revision it had seen, or nil, and cursor is that of
// this revision. A client that doesn't say which files it had seen gets the cursor of its
// operation instead.
func (w *work) parentBase(o Operation, known *item, cursor *int64) error {
	var submitted, submittedPath, at, actor string
	var head, request []byte
	var accepted int64
	err := w.s.db.QueryRow(`SELECT r.head,r.cursor,r.edited,r.actor,o.request,o.submitted,o.submitted_path FROM vault_operations o JOIN vault_revisions r ON o.cursor=r.cursor WHERE o.op_id=? AND r.id=? AND o.device=?`, o.ParentOpID, o.EntityID, o.DeviceID).Scan(&head, &accepted, &at, &actor, &request, &submitted, &submittedPath)
	if errors.Is(err, sql.ErrNoRows) {
		return reject("parent operation not yet received")
	}
	if err != nil {
		return err
	}
	if o.Seen == 0 {
		*cursor = accepted
	}
	var parent Operation
	if err = json.Unmarshal(request, &parent); err != nil {
		return err
	}
	var origin item
	if err = json.Unmarshal(head, &origin); err != nil {
		return err
	}
	t, err := time.Parse(time.RFC3339Nano, at)
	if err != nil {
		return err
	}
	w.parentStamp = merge.Stamp{At: t, Device: actor, Seq: parent.DeviceSequence}
	if submitted != "" {
		origin.Hash = submitted
	}
	// A lost edit did not observe the remote tombstone in its own
	// receipt. The same applies to losing rename and parent fields.
	// A chained offline successor knows the submitted values only.
	if parent.Kind != OpKindThread {
		origin.LifeAt = w.parentStamp
	}
	if parent.Kind == OpKindAsset {
		origin.ContentAt = w.parentStamp
	}
	if submittedPath != "" {
		if path.Base(submittedPath) != path.Base(origin.Path) {
			origin.NameAt = w.parentStamp
		}
		if parentPath(submittedPath) != parentPath(origin.Path) {
			origin.ParentAt = w.parentStamp
		}
		origin.Path = submittedPath
	}
	// The device hasn't seen the threads that the server merged in since.
	origin.Threads, origin.ThreadClocks = nil, nil
	if known != nil {
		origin.Threads, origin.ThreadClocks = known.Threads, known.ThreadClocks
	}
	w.origin = &origin
	return nil
}

// Git sync and the assistant bring their own base, which may not be a revision.
// Other clients send the text only so that a wrong base doesn't go unnoticed.
func (w *work) checkBaseText(text string, own bool) (err error) {
	if !validNote(text) {
		return reject("invalid base text")
	}
	if own {
		w.b.Base, err = w.s.saveText(text)
		return err
	}
	if w.b.Base != "" && hash([]byte(text)) != w.b.Base {
		return reject("base text does not match the known revision")
	}
	return nil
}
