package vault

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"path"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"folio/internal/merge"
)

type work struct {
	s           *Store
	heads       map[string]*item
	b           batch
	stamp       merge.Stamp
	origin      *item
	baseCursor  int64
	parentStamp merge.Stamp
	summary     map[string]string
	alternative map[string]string
}

func (s *Store) begin(o Operation, digest string) *work {
	now := time.Now().UTC()
	t := o.EditedAt.UTC()
	estimated := t.IsZero() || o.Source == "external" || o.Source == "git"
	if t.IsZero() {
		t = now
	} else if o.ClockOffsetMs >= -86400000 && o.ClockOffsetMs <= 86400000 {
		t = t.Add(time.Duration(o.ClockOffsetMs) * time.Millisecond)
	} else {
		estimated = true
	}
	if t.After(now.Add(time.Minute)) {
		t = now
		estimated = true
	}
	b := batch{Op: o, Source: o.Source, Digest: digest, Received: now, At: t, Estimated: estimated}
	b.Op.Text = ""
	b.Op.Data = nil
	b.Op.BaseText = nil
	return &work{s: s, heads: maps.Clone(s.items), b: b, stamp: merge.Stamp{At: t, Device: o.DeviceID, Seq: o.DeviceSequence}, summary: map[string]string{}, alternative: map[string]string{}}
}
func (w *work) add(id, p string, kind Kind) *item {
	h := &item{Entry: Entry{ID: id, Path: p, Kind: kind, Revision: 1}, Name: path.Base(p), NameAt: w.stamp, ParentAt: w.stamp, LifeAt: w.stamp, ContentAt: w.stamp, UpdatedAt: w.stamp.At}
	w.heads[id] = h
	return h
}
func (w *work) touch(id string) *item {
	h := w.heads[id]
	if h != w.s.items[id] {
		return h
	}
	n := *h
	n.Revision++
	n.BranchFrom = 0
	n.UpdatedAt = w.stamp.At
	w.heads[id] = &n
	return &n
}
func (w *work) explain(id, text string) {
	if text != "" {
		if w.summary[id] != "" {
			w.summary[id] += "; "
		}
		w.summary[id] += text
	}
}
func (w *work) wins(current, base merge.Stamp) bool {
	return current == base || current == w.parentStamp || current.Device == w.stamp.Device && current.Seq < w.stamp.Seq || merge.Later(w.stamp, current)
}
func (s *Store) revision(id string, rev int64) (*item, int64, error) {
	var buf []byte
	var c int64
	var h item
	err := s.db.QueryRow(`SELECT head,cursor FROM vault_revisions WHERE id=? AND revision=?`, id, rev).Scan(&buf, &c)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, ErrNotFound
	}
	if err != nil {
		return nil, 0, err
	}
	if err = json.Unmarshal(buf, &h); err != nil {
		return nil, 0, err
	}
	return &h, c, nil
}

// When the client continued typing before a receipt arrived, it edited its
// own submission, NOT the merged result. Retain both while the item exists.
func (w *work) base(o Operation, h *item) error {
	var err error
	if o.ParentOpID != "" {
		var submitted, p, at, actor string
		var raw, req []byte
		err = w.s.db.QueryRow(`SELECT r.head,r.cursor,r.edited,r.actor,o.request,o.submitted,o.submitted_path FROM vault_operations o JOIN vault_revisions r ON o.cursor=r.cursor WHERE o.op_id=? AND r.id=? AND o.device=?`, o.ParentOpID, o.EntityID, o.DeviceID).Scan(&raw, &w.baseCursor, &at, &actor, &req, &submitted, &p)
		if errors.Is(err, sql.ErrNoRows) {
			return errors.New("parent operation not yet received")
		}
		if err != nil {
			return err
		}
		var parent Operation
		var origin item
		if err = json.Unmarshal(req, &parent); err != nil {
			return err
		}
		if err = json.Unmarshal(raw, &origin); err != nil {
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
		if p != "" {
			if path.Base(p) != path.Base(origin.Path) {
				origin.NameAt = w.parentStamp
			}
			if parentPath(p) != parentPath(origin.Path) {
				origin.ParentAt = w.parentStamp
			}
			origin.Path = p
		}
		// Threads the device had seen: those of its last known revision.
		origin.Threads, origin.ThreadClocks = nil, nil
		if o.BaseRevision > 0 {
			known, _, err := w.s.revision(h.ID, o.BaseRevision)
			if err != nil && !errors.Is(err, ErrNotFound) {
				return err
			}
			if known != nil {
				origin.Threads, origin.ThreadClocks = known.Threads, known.ThreadClocks
			}
		}
		w.origin = &origin
	} else if o.BaseRevision > 0 {
		w.origin, w.baseCursor, err = w.s.revision(h.ID, o.BaseRevision)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
	}
	if w.origin != nil {
		w.b.Base = w.origin.Hash
	}
	if o.BaseText != nil {
		if !validNote(*o.BaseText) {
			return errors.New("invalid base text")
		}
		digest := hash([]byte(*o.BaseText))
		if o.Source == "git" {
			w.b.Base, err = w.s.saveText(*o.BaseText)
			if err != nil {
				return err
			}
		} else if w.b.Base != "" && digest != w.b.Base {
			return errors.New("base text does not match the known revision")
		}
	}
	if w.origin == nil {
		w.origin = &item{Entry: Entry{Path: h.Path, Kind: h.Kind}}
	}
	w.b.SubmittedPath = w.origin.Path
	w.b.Submitted = w.b.Base
	return nil
}
func validNote(text string) bool {
	return len(text) <= noteLimit && utf8.ValidString(text) && !strings.ContainsRune(text, 0)
}
func (w *work) textBase() (string, error) {
	if w.b.Base == "" {
		return "", ErrNotFound
	}
	b, err := w.s.blobs.ReadFile(w.b.Base)
	return string(b), err
}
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
		return errors.New("merged note exceeds size limit")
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
func (w *work) edit(h *item, o Operation) error {
	if h.Kind != KindNote || !validNote(o.Text) {
		return errors.New("expected a UTF-8 note of at most 4 MiB")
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
func (w *work) asset(h *item, data []byte) error {
	if h.Kind != KindAsset {
		return errors.New("not an attachment")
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
func (w *work) mutate(o Operation) error {
	if req := o.RequiredEntry; req != nil {
		if current := w.heads[req.ID]; current == nil || current.Entry != *req || current.Deleted {
			return ErrStale
		}
	}
	old := w.heads[o.EntityID]
	if o.Kind == OpKindCreate || o.Kind == OpKindAsset && old == nil {
		if old != nil || o.BaseRevision != 0 || o.ParentOpID != "" {
			return ErrStale
		}
		if w.s.purgeCursor != 0 {
			purged, err := w.s.Purged(o.EntityID)
			if err != nil {
				return err
			}
			if purged {
				return ErrStale
			}
		}
		kind := o.FileKind
		if o.Kind == OpKindAsset {
			kind = KindAsset
		} else if kind == "" {
			kind = KindNote
		}
		if kind != KindNote && kind != KindFolder && !(kind == KindAsset && o.Kind == OpKindAsset) {
			return errors.New("unsupported file kind")
		}
		// Independent devices may have queued the very same attachment. Bind
		// dependent offline operations to the already published identity, not
		// to a second file or to a future occupant of this spelling.
		if o.Kind == OpKindAsset && o.Source == "browser" {
			for _, existing := range w.heads {
				if !existing.Deleted && existing.Kind == KindAsset && existing.Path == o.Path &&
					existing.Size == int64(len(o.Data)) && existing.Hash == hash(o.Data) {
					w.touch(existing.ID)
					w.b.UploadAlias, w.b.Op.EntityID = o.EntityID, existing.ID
					w.b.SubmittedPath, w.b.Submitted = existing.Path, existing.Hash
					return nil
				}
			}
		}
		h := w.add(o.EntityID, o.Path, kind)
		w.b.SubmittedPath = o.Path
		if err := w.locate(h, o); err != nil {
			return err
		}
		switch kind {
		case KindNote:
			if !validNote(o.Text) {
				return errors.New("invalid note")
			}
			h.Text = o.Text
			var err error
			w.b.Submitted, err = w.s.saveText(o.Text)
			if err != nil {
				return err
			}
		case KindAsset:
			return w.asset(h, o.Data)
		}
		return nil
	}
	if old == nil {
		return ErrNotFound
	}
	if o.Strict && (o.BaseRevision != old.Revision || old.Deleted != (o.Kind == OpKindRestore && o.RestoreRevision == 0)) {
		return ErrStale
	}
	if err := w.base(o, old); err != nil {
		return err
	}
	h := w.touch(old.ID)
	switch o.Kind {
	case OpKindEdit:
		if err := w.edit(h, o); err != nil {
			return err
		}
		w.life(h, false)
	case OpKindAsset:
		if err := w.asset(h, o.Data); err != nil {
			return err
		}
		w.life(h, false)
	case OpKindMove:
		if err := w.locate(h, o); err != nil {
			return err
		}
		w.b.SubmittedPath = o.Path
		w.life(h, false)
	case OpKindTrash:
		if o.Strict && !o.Recursive && h.Kind == KindFolder {
			for _, child := range w.heads {
				if !child.Deleted && nested(child.Path, h.Path) {
					return errors.New("nonempty folder")
				}
			}
		}
		w.life(h, true)
	case OpKindRestore:
		if o.RestoreRevision > 0 {
			r, _, err := w.s.revision(h.ID, o.RestoreRevision)
			if err != nil {
				return err
			}
			if err = w.s.hydrate(r); err != nil {
				return err
			}
			w.b.Submitted = r.Hash
			h.BranchFrom = o.RestoreRevision
			switch h.Kind {
			case KindNote:
				if err = w.combine(h, h.Text, r.Text); err != nil {
					return err
				}
			case KindAsset:
				h.Hash = r.Hash
				h.Size = r.Size
				h.ContentAt = w.stamp
			}
		}
		w.life(h, false)
	case OpKindThread:
		if err := w.thread(h, o.Thread); err != nil {
			return err
		}
	default:
		return errors.New("unsupported vault operation")
	}
	return nil
}

var errDiskChanged = errors.New("file changed during save")

func (s *Store) Apply(o Operation) (Receipt, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.finish(); err != nil {
		return Receipt{}, err
	}
	if !ValidID(o.EntityID) || o.OpID == "" || len(o.OpID) > 512 || o.DeviceID == "" || len(o.DeviceID) > 512 || o.BaseRevision < 0 || o.RestoreRevision < 0 {
		return Receipt{}, errors.New("invalid operation identity or revision")
	}
	if o.Source == "" {
		o.Source = "browser"
	}
	if strings.HasPrefix(o.OpID, "implicit:") {
		return Receipt{}, errors.New("reserved operation ID")
	}
	digest := o.RequestHash
	if digest == "" {
		raw, err := json.Marshal(o)
		if err != nil {
			return Receipt{}, err
		}
		digest = hash(raw) + ":" + o.Source
		if o.Kind == OpKindAsset {
			digest += ":" + hash(o.Data)
		}
	}
	if r, err := s.replay(o.OpID, digest); !errors.Is(err, ErrNotFound) {
		return r, err
	}
	if o.Source == "browser" && s.items[o.EntityID] == nil {
		var canonical string
		err := s.db.QueryRow(`SELECT canonical FROM vault_upload_aliases WHERE device=? AND provisional=?`, o.DeviceID, o.EntityID).Scan(&canonical)
		if err == nil {
			if o.ParentOpID == "" {
				return Receipt{}, ErrStale
			}
			o.EntityID = canonical
		} else if !errors.Is(err, sql.ErrNoRows) {
			return Receipt{}, err
		}
	}
	if o.Kind == OpKindAsset && o.BaseRevision == 0 && o.ParentOpID == "" && s.items[o.EntityID] != nil {
		return Receipt{}, ErrStale
	}
	// Detect terminal writes before choosing a merge head, even if watcher
	// delivery is still pending. Structural operations also inventory children.
	structural := o.Kind != OpKindEdit && o.Kind != OpKindThread
	if !structural {
		if h := s.items[o.EntityID]; h != nil && !h.Deleted {
			actual, err := token(s.root, h.Path)
			if err != nil {
				return Receipt{}, err
			}
			structural = actual != h.Hash
		}
	}
	if structural {
		if err := s.reconcile(o.Kind == OpKindEdit || o.Kind == OpKindThread); err != nil {
			return Receipt{}, err
		}
	}
	for attempt := 0; ; attempt++ {
		w := s.begin(o, digest)
		if err := w.mutate(o); err != nil {
			return Receipt{}, err
		}
		err := w.publish(nil)
		if attempt == 0 && errors.Is(err, errDiskChanged) {
			if err = s.reconcile(true); err != nil {
				return Receipt{}, err
			}
			continue
		}
		if err != nil {
			return Receipt{}, err
		}
		h := s.items[w.b.Op.EntityID]
		return Receipt{OpID: o.OpID, Entry: h.Entry, Cursor: s.cursor, Merge: w.summary[h.ID], Text: h.Text}, nil
	}
}
func diskToken(h *item) string {
	if h.Kind == KindFolder {
		return directory
	}
	return h.Hash
}
func (w *work) publish(observed map[string]string) error {
	id := w.b.Op.EntityID
	old := w.s.items[id]
	if observed != nil || old == nil || old.Deleted || (w.b.Op.Kind != OpKindEdit && w.b.Op.Kind != OpKindThread) {
		if err := w.layout(); err != nil {
			return err
		}
		if err := w.rewriteMoves(); err != nil {
			return err
		}
	}
	if h := w.heads[id]; w.b.Op.Kind == OpKindCreate && h.Kind == KindNote {
		_, incoming, err := w.repairOffline(h, "", h.Text)
		if err != nil {
			return err
		}
		h.Text = incoming
	}
	changed := make([]string, 0)
	for id, h := range w.heads {
		if old := w.s.items[id]; old != h {
			// Renaming a subtree can repair links outside the grant. Check both
			// sides of every implicit move before writing the journal.
			if root := w.b.Op.RestrictedFolder; root != "" && (!nested(h.Path, root) || old != nil && !nested(old.Path, root)) {
				return errors.New("change crosses folder grant")
			}
			changed = append(changed, id)
		}
	}
	slices.Sort(changed)
	// The explicit receipt ends the batch even when an implicit edit belongs to
	// a lexicographically later ID.
	if i := slices.Index(changed, w.b.Op.EntityID); i >= 0 {
		copy(changed[i:], changed[i+1:])
		changed[len(changed)-1] = w.b.Op.EntityID
	}
	external := observed != nil
	if !external {
		observed = map[string]string{}
	}
	desired := map[string]string{}
	for _, id := range changed {
		h := w.heads[id]
		old := w.s.items[id]
		// Keep a recursive deletion together in the tree and change feed.
		// Older tombstones without a group retain the stamp-based fallback.
		if !h.Deleted {
			h.TrashGroup = ""
		} else if h.LifeAt == w.stamp {
			h.TrashGroup = w.b.Op.OpID
		}
		if !external && old != nil && !old.Deleted {
			observed[old.Path] = diskToken(old)
		}
		if h.Kind == KindNote && (old == nil || old.Text != h.Text) {
			if !validNote(h.Text) {
				return errors.New("resulting note exceeds size limit")
			}
			var err error
			h.Hash, err = w.s.saveText(h.Text)
			if err != nil {
				return err
			}
			h.Size = int64(len(h.Text))
			if old != nil {
				mapThreads(h, old.Text)
			}
		}
		if !h.Deleted {
			desired[h.Path] = diskToken(h)
		}
		w.b.Changes = append(w.b.Changes, change{h, w.summary[id], w.alternative[id]})
	}
	if len(changed) == 0 {
		return nil
	}
	if external {
		for _, h := range w.heads {
			if !h.Deleted {
				desired[h.Path] = diskToken(h)
			}
		}
	}
	for p, before := range observed {
		if desired[p] != before {
			w.b.Disk = append(w.b.Disk, delta{p, before, desired[p]})
		}
	}
	for p, after := range desired {
		if _, ok := observed[p]; !ok {
			w.b.Disk = append(w.b.Disk, delta{p, "", after})
		}
	}
	slices.SortFunc(w.b.Disk, func(a, b delta) int { return strings.Compare(a.Path, b.Path) })
	for _, d := range w.b.Disk {
		actual, err := token(w.s.root, d.Path)
		if err != nil {
			return err
		}
		if actual != d.Before {
			return errDiskChanged
		}
	}
	w.b.prepared = w.heads
	return w.s.commit(&w.b)
}
