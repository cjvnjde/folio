package ai

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

// changes keeps what the tools of a run change until the run is over. Then the
// owner's browser makes the changes, or the server when no browser takes them:
// saving.go. It is the assistant's side of tools.Changes: each change is checked
// against the staged vault, and none is saved before the end.
type changes struct {
	*staged
	run  string
	page string // ID of the open note
	// The parts of the page that the run may change, or nil for all of it.
	spans []tools.Span
	// In a comment, the run may change nothing but the passage and the canvases
	// that it shows.
	comment bool
	shown   map[string]bool

	count    int // of calls that change something
	steps    []*step
	icons    map[string]vault.Icon // by the ID of the note
	canvases map[string]*canvas    // by ID
	drawn    []string              // IDs of those that were there before and changed
	sizes    []ProposedEdit        // of blocks on the page
	about    *subject              // of a comment on a picture
	drawing  *ProposedEdit         // on that picture
	ask      func(context.Context, tools.CanvasCall) (tools.CanvasResult, error)
	memory
	studio
}

// A step is something to do with a file, in the order of the calls.
type step struct {
	VaultAction
	id string
}

// canvas is one that the run looked at or changed.
type canvas struct {
	entry *vault.Entry // the file that it starts from, or absent for an empty one
	edits []tools.CanvasEdit
	file  string // with these edits, as the browser wrote it
}

// recorder is the changes as one call sees them.
type recorder struct {
	*changes
	call *tools.Call
}

func (r recorder) Begin(tool string, _ any, target tools.Target) (*tools.Change, tools.Fields, error) {
	r.count++
	ch := &tools.Change{Seed: fmt.Sprintf("%s:%d", r.run, r.count)}
	ch.OpID, ch.EditedAt = ch.Seed, time.Now().UTC()
	if target.State != tools.Absent {
		var err error
		if ch.Before, err = r.call.Find(target); err != nil {
			return nil, nil, err
		}
		ch.EntityID = ch.Before.ID
	}
	if r.comment && ch.EntityID != r.page && ch.EntityID != "" && !r.shown[ch.EntityID] {
		return nil, nil, problem("out_of_scope", "In a comment you can only change its passage and the canvases in it, or draw a new one. Suggest the chat for anything else.")
	}
	return ch, nil, nil
}

func (r recorder) Editable(id string) []tools.Span {
	if id != r.page || r.spans == nil {
		return nil
	}
	d := r.drafts[id]
	var now []tools.Span
	for _, s := range r.spans {
		now = append(now, d.now(s))
	}
	return now
}

func (r recorder) Apply(ch *tools.Change) (tools.Fields, error) {
	e := ch.Before.Entry
	out := tools.Fields{"path": e.Path}
	switch ch.Kind {
	case vault.OpKindCreate:
		action := VaultAction{Kind: ChangeKindCreateNote, Path: ch.Path}
		if ch.FileKind == vault.KindFolder {
			action.Kind = ChangeKindCreateFolder
		}
		out["path"] = ch.Path
		if err := r.create(ch, ch.FileKind, action); err != nil {
			return nil, err
		}
		if ch.FileKind == vault.KindNote {
			d := newDraft(vault.Document{Entry: r.entries[ch.EntityID], Text: ch.Text})
			d.Size = int64(len(ch.Text))
			r.drafts[ch.EntityID] = d
		}
		return out, nil
	case vault.OpKindAsset:
		out["path"] = ch.Path
		if ch.Copy == nil {
			r.write(ch)
			return out, nil
		}
		return out, r.copy(ch)
	case vault.OpKindEdit:
		if len(ch.Edits) == 0 {
			out["unchanged"] = true
		}
		return out, r.edit(e.ID, ch.Edits)
	case vault.OpKindMove:
		out["path"] = ch.Path
		if err := r.move(e, ch.Path); err != nil {
			return nil, err
		}
		if ch.Icon != nil {
			r.icon(e.ID, *ch.Icon)
		}
		return out, nil
	case vault.OpKindTrash:
		return out, r.trash(e, ch.OpID)
	case vault.OpKindRestore:
		if ch.RestoreRevision > 0 {
			return out, r.restoreVersion(e, ch)
		}
		return out, r.restore(e)
	case vault.OpKindThread:
		return out, r.discuss(e, ch)
	}
	return nil, problem("unsupported", "This change is not possible here.")
}

func (c *changes) create(ch *tools.Change, kind vault.Kind, action VaultAction) error {
	if err := c.free(ch.Path, kind); err != nil {
		return err
	}
	c.put(vault.Entry{ID: ch.EntityID, Path: ch.Path, Kind: kind})
	c.steps = append(c.steps, &step{action, ch.EntityID})
	return nil
}

func (r recorder) edit(id string, edits []tools.Edit) error {
	if id == r.page && len(edits) > 0 && (len(r.sizes) > 0 || r.drawing != nil) {
		return errMixed
	}
	for _, e := range edits {
		if spans := r.Editable(id); spans != nil && !slices.ContainsFunc(spans, func(s tools.Span) bool { return s.From <= e.From && e.To <= s.To }) {
			return problem("out_of_scope", "Change only the text that the owner selected.")
		}
	}
	d, err := r.draft(id)
	if err != nil {
		return err
	}
	d.apply(edits)
	return nil
}

// write changes the text of an attachment.
func (r recorder) write(ch *tools.Change) {
	if len(ch.Edits) == 0 {
		return
	}
	e := ch.Before.Entry
	d := r.drafts[e.ID]
	if d == nil {
		d = newDraft(ch.Before)
		r.drafts[e.ID] = d
	}
	d.apply(ch.Edits)
	e.Size = d.Size
	r.entries[e.ID] = e
}

// copy makes an attachment from another one. A canvas or text file is copied with
// what the run changed in it.
func (r recorder) copy(ch *tools.Change) error {
	source := ch.Copy.ID
	if r.returning[source] {
		return errReturning
	}
	// The copy has the contents of a file that the owner shared by name only.
	if r.linkOnly[source] {
		r.linkOnly[ch.EntityID] = true
	}
	action := VaultAction{Kind: ChangeKindCopy, Path: ch.Path}
	if tools.IsCanvas(ch.Copy.Path) && tools.IsCanvas(ch.Path) {
		from := r.canvas(source)
		if err := r.create(ch, vault.KindAsset, VaultAction{Kind: ChangeKindCreateCanvas, Path: ch.Path, Entry: from.entry}); err != nil {
			return err
		}
		r.canvases[ch.EntityID] = &canvas{from.entry, slices.Clone(from.edits), from.file}
		return nil
	}
	if from, ok := r.sources[source]; ok {
		source = from
	}
	original, ok := r.docs.Lookup(source)
	if !ok {
		return problem("not_saved", "This file is new. It can be copied in the next request.")
	}
	action.Entry = &original
	if err := r.create(ch, vault.KindAsset, action); err != nil {
		return err
	}
	e := r.entries[ch.EntityID]
	e.Hash, e.Size = ch.Copy.Hash, ch.Copy.Size
	r.entries[e.ID], r.sources[e.ID] = e, source
	if d := r.drafts[ch.Copy.ID]; d != nil {
		same := newDraft(vault.Document{Entry: e, Text: d.Text})
		same.saved, same.edits = d.saved, slices.Clone(d.edits)
		r.drafts[e.ID] = same
	}
	return nil
}

// target names a file for the browser: by its entry in the vault, or for a new
// one by the path that it has at this point.
func (c *changes) target(kind ChangeKind, e vault.Entry) VaultAction {
	action := VaultAction{Kind: kind, Path: e.Path}
	if known, ok := c.docs.Lookup(e.ID); ok {
		action.Entry = &known
	}
	return action
}

func (c *changes) move(e vault.Entry, to string) error {
	if to == e.Path {
		return nil
	}
	if e.Kind == vault.KindFolder && tools.Inside(e.Path, to) {
		return problem("invalid_destination", "A folder can't be moved inside itself.")
	}
	if err := c.free(to, e.Kind); err != nil {
		return err
	}
	if made := c.made(e); made != nil && e.Kind != vault.KindFolder {
		// Make it at its new place instead, after the folders for it.
		c.steps = append(slices.DeleteFunc(c.steps, func(s *step) bool { return s == made }), made)
		made.Path = to
		if d := c.drafts[e.ID]; d != nil && e.Kind == vault.KindNote {
			d.Text = links.NewIndex(c.paths()).Relocate(d.Text, e.Path, to)
			d.Size = int64(len(d.Text))
		}
	} else {
		action := c.target(ChangeKindMove, e)
		action.To = to
		c.steps = append(c.steps, &step{action, e.ID})
	}
	c.moved = true
	c.change(e, func(e *vault.Entry) { e.Path = to })
	return nil
}

// icon keeps the picture that a note gets as its icon. Nothing has to be done when it
// should have none and has none.
func (c *changes) icon(note string, icon vault.Icon) {
	delete(c.icons, note)
	if _, has := c.at(vault.IconPath(note)); has || len(icon.Data) > 0 {
		c.icons[note] = icon
	}
}

// made is the step that makes a new file.
func (c *changes) made(e vault.Entry) *step {
	if _, known := c.docs.Lookup(e.ID); known {
		return nil
	}
	for _, s := range c.steps {
		if s.id == e.ID && s.Kind != ChangeKindMove {
			return s
		}
	}
	return nil
}

func (c *changes) trash(e vault.Entry, group string) error {
	if made := c.made(e); made != nil && e.Kind != vault.KindFolder {
		// Nobody has seen it yet.
		c.steps = slices.DeleteFunc(c.steps, func(s *step) bool { return s.id == e.ID })
		delete(c.entries, e.ID)
		delete(c.drafts, e.ID)
		return nil
	}
	c.steps = append(c.steps, &step{c.target(ChangeKindTrash, e), e.ID})
	c.change(e, func(e *vault.Entry) { e.Deleted, e.TrashGroup = true, group })
	return nil
}

func (c *changes) restore(e vault.Entry) error {
	if err := c.free(e.Path, e.Kind); err != nil {
		return problem("exists", "There is another file at "+e.Path+" now. Move that one first.")
	}
	c.steps = append(c.steps, &step{c.target(ChangeKindRestore, e), e.ID})
	c.change(e, func(e *vault.Entry) { e.Deleted, e.TrashGroup = false, "" })
	return nil
}

// restoreVersion puts the text of an older version into a note like any other
// edit, so that it can be undone.
func (r recorder) restoreVersion(e vault.Entry, ch *tools.Change) error {
	if err := r.readable(e.ID); err != nil {
		return err
	}
	if e.Kind != vault.KindNote {
		if len(r.canvas(e.ID).edits) > 0 {
			return problem("not_saved", "You changed this canvas already. Finish, and go back to an older version in the next request.")
		}
		if r.drafts[e.ID] != nil {
			return problem("not_saved", "You changed this file already. Finish, and go back to an older version in the next request.")
		}
		action := r.target(ChangeKindRestore, e)
		action.Revision = ch.RestoreRevision
		r.steps = append(r.steps, &step{action, e.ID})
		r.returning[e.ID] = true
		return nil
	}
	doc, err := r.Read(e.ID)
	if err != nil {
		return err
	}
	if doc.Text == ch.Text {
		return nil
	}
	if err := r.edit(e.ID, []tools.Edit{tools.Difference(doc.Text, ch.Text)}); err != nil {
		return err
	}
	d := r.drafts[e.ID]
	d.restored = append(d.restored, ch.Text)
	return nil
}

func (c *changes) discuss(e vault.Entry, ch *tools.Change) error {
	d, err := c.draft(e.ID)
	if err != nil {
		return err
	}
	t := *ch.Thread
	t.UpdatedAt = ch.EditedAt
	at := slices.IndexFunc(d.Threads, func(old vault.Thread) bool { return old.ID == t.ID })
	switch {
	case at < 0:
		d.Threads = append(d.Threads, t)
		d.moved[t.ID] = true
	case ch.DeleteThread:
		d.Threads = slices.Delete(slices.Clone(d.Threads), at, at+1)
		delete(d.discussed, t.ID)
		if saved, err := c.docs.Read(e.ID); err == nil && slices.ContainsFunc(saved.Threads, func(old vault.Thread) bool { return old.ID == t.ID }) {
			d.deleted = append(d.deleted, t)
		}
		return nil
	default:
		if old := d.Threads[at]; old.From != t.From || old.Quote != t.Quote || old.Status == vault.ThreadStatusDetached && t.Status == vault.ThreadStatusOpen {
			d.moved[t.ID] = true
		}
		d.Threads = slices.Clone(d.Threads)
		d.Threads[at] = t
	}
	d.discussed[t.ID] = true
	return nil
}

// canvas is what the run knows of a canvas.
func (c *changes) canvas(id string) *canvas {
	v := c.canvases[id]
	if v == nil {
		v = &canvas{}
		if e, ok := c.docs.Lookup(id); ok {
			v.entry = &e
		}
		c.canvases[id] = v
	}
	return v
}

func (r recorder) Look(call tools.CanvasCall) (tools.CanvasResult, error) {
	if err := r.readable(call.Entry.ID); err != nil {
		return tools.CanvasResult{}, err
	}
	v := r.canvas(call.Entry.ID)
	call.Entry, call.Edits = v.entry, v.edits
	return r.ask(r.call.Context, call)
}

func (r recorder) Draw(ch *tools.Change, edit tools.CanvasEdit) (tools.CanvasResult, tools.Fields, error) {
	v := &canvas{}
	if ch.Before.ID != "" {
		if err := r.readable(ch.Before.ID); err != nil {
			return tools.CanvasResult{}, nil, err
		}
		v = r.canvas(ch.Before.ID)
	} else if err := r.free(ch.Path, vault.KindAsset); err != nil {
		return tools.CanvasResult{}, nil, err
	}
	edits := append(slices.Clone(v.edits), edit)
	seen, err := r.ask(r.call.Context, tools.CanvasCall{Entry: v.entry, Edits: edits, File: true})
	if err != nil {
		return seen, nil, err
	}
	v.edits, v.file = edits, seen.File
	if ch.Before.ID == "" {
		if err := r.create(ch, vault.KindAsset, VaultAction{Kind: ChangeKindCreateCanvas, Path: ch.Path}); err != nil {
			return seen, nil, err
		}
		r.canvases[ch.EntityID] = v
		r.shown[ch.EntityID] = true
	} else if r.made(ch.Before.Entry) == nil && !slices.Contains(r.drawn, ch.Before.ID) {
		r.drawn = append(r.drawn, ch.Before.ID)
	}
	return seen, tools.Fields{}, nil
}

// proposal is everything for the browser to do.
func (c *changes) proposal() (edits []ProposedEdit, actions []VaultAction) {
	edits, steps := c.todo()
	for _, s := range steps {
		actions = append(actions, s.VaultAction)
	}
	return edits, actions
}

// todo is all that the run changed, in the order in which it has to be done. The
// text of a note has to change before its file does. A copy of a canvas or text
// file is made before the original changes.
func (c *changes) todo() (edits []ProposedEdit, actions []step) {
	if edits = c.sizes; c.drawing != nil {
		edits = []ProposedEdit{*c.drawing}
	}
	ids := make([]string, 0, len(c.drafts))
	for id := range c.drafts {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	for _, id := range ids {
		d := c.drafts[id]
		if len(d.edits) == 0 || d.Revision == 0 || d.Kind != vault.KindNote {
			continue
		}
		if id == c.page {
			edits = d.proposed()
			continue
		}
		entry := d.Entry
		if saved, ok := c.docs.Lookup(id); ok && c.moved {
			entry.Path = saved.Path // it moves later
		}
		actions = append(actions, step{VaultAction{Kind: ChangeKindEdit, Path: entry.Path, Entry: &entry, Edits: d.proposed()}, id})
	}
	for _, s := range c.steps {
		switch s.Kind {
		case ChangeKindCreateNote:
			if d := c.drafts[s.id]; d != nil {
				s.Text = &d.Text
			}
		case ChangeKindCreateCanvas:
			s.Canvas = c.canvas(s.id).edits
		}
		actions = append(actions, *s)
	}
	for _, id := range slices.Sorted(maps.Keys(c.icons)) {
		if e, ok := c.entries[id]; ok && !e.Deleted {
			action := c.target(ChangeKindIcon, e)
			action.Picture = c.icons[id].Data
			actions = append(actions, step{action, id})
		}
	}
	for _, id := range c.drawn {
		if e := c.entries[id]; !e.Deleted {
			action := c.target(ChangeKindEditCanvas, e)
			action.Canvas = c.canvas(id).edits
			actions = append(actions, step{action, id})
		}
	}
	for _, id := range ids {
		d, e := c.drafts[id], c.entries[id]
		if e.Deleted {
			continue
		}
		if e.Kind == vault.KindAsset && len(d.edits) > 0 {
			action := c.target(ChangeKindEditFile, e)
			action.Edits = d.proposed()
			actions = append(actions, step{action, id})
		}
		for _, t := range d.Threads {
			if d.discussed[t.ID] {
				action := c.target(ChangeKindThread, e)
				action.Thread, action.Anchored = &t, d.moved[t.ID]
				from, ok := offset.Bytes(d.Text, t.From)
				if action.Anchored && ok && strings.HasPrefix(d.Text[from:], t.Quote) {
					t.Prefix, t.Suffix = tools.Nearby(d.Text[:from], d.Text[from+len(t.Quote):])
				}
				actions = append(actions, step{action, id})
			}
		}
		for _, t := range d.deleted {
			action := c.target(ChangeKindDeleteThread, e)
			action.Thread = &t
			actions = append(actions, step{action, id})
		}
	}
	return edits, actions
}
