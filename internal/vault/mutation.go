package vault

// mutate changes the heads as the operation asks. It has one method for each
// kind of operation.
func (w *work) mutate(o Operation) error {
	if req := o.RequiredEntry; req != nil {
		if current := w.heads[req.ID]; current == nil || current.Entry != *req || current.Deleted {
			return ErrStale
		}
	}
	old := w.heads[o.EntityID]
	if o.Kind == OpKindCreate || o.Kind == OpKindAsset && old == nil {
		return w.create(o)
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
	if old.Deleted && (o.Kind == OpKindEdit || o.Kind == OpKindThread) {
		if err := w.relinkTrashed(h); err != nil {
			return err
		}
		w.corrected[h.ID] = o.Kind == OpKindThread
	}
	switch o.Kind {
	case OpKindEdit:
		return w.edit(h, o)
	case OpKindAsset:
		return w.upload(h, o)
	case OpKindMove:
		return w.move(h, o)
	case OpKindTrash:
		return w.trash(h, o)
	case OpKindRestore:
		return w.restore(h, o)
	case OpKindThread:
		return w.thread(h, o.Thread)
	}
	return reject("unsupported vault operation")
}

func (w *work) create(o Operation) error {
	if w.heads[o.EntityID] != nil || o.BaseRevision != 0 || o.ParentOpID != "" {
		return ErrStale
	}
	if w.s.purgeCursor != 0 {
		if purged, err := w.s.Purged(o.EntityID); err != nil {
			return err
		} else if purged {
			return ErrStale
		}
	}
	kind, err := createdKind(o)
	if err != nil {
		return err
	}
	if kind == KindAsset && o.Source.inBrowser() && w.reuseUpload(o) {
		return nil
	}
	h := w.add(o.EntityID, o.Path, kind)
	w.b.SubmittedPath = o.Path
	if err := w.locate(h, o); err != nil {
		return err
	}
	switch kind {
	case KindNote:
		if !validNote(o.Text) {
			return reject("invalid note")
		}
		h.Text = o.Text
		w.b.Submitted, err = w.s.saveText(o.Text)
	case KindAsset:
		err = w.replaceAsset(h, o.Data)
	}
	return err
}

func createdKind(o Operation) (Kind, error) {
	switch {
	case o.Kind == OpKindAsset:
		return KindAsset, nil
	case o.FileKind == "":
		return KindNote, nil
	case o.FileKind == KindNote || o.FileKind == KindFolder:
		return o.FileKind, nil
	}
	return "", reject("unsupported file kind")
}

// Independent devices may have queued the very same attachment. Bind
// dependent offline operations to the already published identity, not
// to a second file or to a future occupant of this spelling.
func (w *work) reuseUpload(o Operation) bool {
	for _, existing := range w.heads {
		if !existing.Deleted && existing.Kind == KindAsset && existing.Path == o.Path &&
			existing.Size == int64(len(o.Data)) && existing.Hash == hash(o.Data) {
			w.touch(existing.ID)
			w.b.UploadAlias, w.b.Op.EntityID = o.EntityID, existing.ID
			w.b.SubmittedPath, w.b.Submitted = existing.Path, existing.Hash
			return true
		}
	}
	return false
}

func (w *work) edit(h *item, o Operation) error {
	if err := w.replaceText(h, o); err != nil {
		return err
	}
	w.life(h, false)
	return nil
}

func (w *work) upload(h *item, o Operation) error {
	if err := w.replaceAsset(h, o.Data); err != nil {
		return err
	}
	w.life(h, false)
	return nil
}

func (w *work) move(h *item, o Operation) error {
	if err := w.locate(h, o); err != nil {
		return err
	}
	w.b.SubmittedPath = o.Path
	w.life(h, false)
	if o.Icon != nil {
		return w.setIcon(h, o.Icon.Data)
	}
	return nil
}

func (w *work) trash(h *item, o Operation) error {
	if o.Strict && !o.Recursive && h.Kind == KindFolder {
		for _, child := range w.heads {
			if !child.Deleted && nested(child.Path, h.Path) {
				return reject("nonempty folder")
			}
		}
	}
	w.life(h, true)
	return nil
}

// restore takes an entry out of the trash, and its content from an earlier
// revision if the operation names one.
func (w *work) restore(h *item, o Operation) error {
	if o.RestoreRevision > 0 {
		if err := w.restoreContent(h, o.RestoreRevision); err != nil {
			return err
		}
	}
	w.life(h, false)
	return nil
}

func (w *work) restoreContent(h *item, revision int64) error {
	r, cursor, err := w.s.revision(h.ID, revision)
	if err != nil {
		return err
	}
	if err = w.s.hydrate(r); err != nil {
		return err
	}
	w.b.Submitted = r.Hash
	h.BranchFrom = revision
	switch h.Kind {
	case KindNote:
		text, err := w.linksOf(r, cursor)
		if err != nil {
			return err
		}
		return w.combine(h, h.Text, text)
	case KindAsset:
		h.Hash = r.Hash
		h.Size = r.Size
		h.ContentAt = w.stamp
	}
	return nil
}
