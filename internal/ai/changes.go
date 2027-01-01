package ai

import (
	"context"
	"fmt"
	"io"
	"maps"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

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
	// The discussion that the run answers in, if it is a comment. Its passage is in
	// spans, but the run may change the whole page.
	thread string

	count    int // of calls that change something
	steps    []*step
	icons    map[string]vault.Icon // by the ID of the note
	canvases map[string]*canvas    // by ID
	drawn    []string              // IDs of those that were there before and changed
	sizes    map[string][]newSize  // by note ID
	spelling map[string]bool       // by note ID, or "" for global
	about    *subject              // of a comment on a picture
	drawing  *ProposedEdit         // on that picture
	openFile string                // ID of the file open at full size when the run began
	ui       []stagedUI            // browser UI actions to run when the answer finishes
	findChat func(context.Context, string) (ChatInfo, bool, error)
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
	entry    *vault.Entry // the file that it starts from, or absent for an empty one
	revision int64        // the version of the file, or 0 for the newest one
	edits    []tools.CanvasEdit
	file     string // with these edits, as the browser wrote it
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
	return ch, nil, nil
}

func (r recorder) Editable(id string) []tools.Span {
	if id != r.page || r.spans == nil || r.thread != "" {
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
	if len(ch.Folds) > 0 {
		folds := r.folds[e.ID]
		if folds == nil {
			folds = map[string]bool{}
			r.folds[e.ID] = folds
		}
		for _, one := range ch.Folds {
			folds[one.Section] = one.Turned
		}
		return out, nil
	}
	if ch.Resize != nil {
		if _, err := r.draft(e.ID); err != nil {
			return nil, err
		}
		if r.sizes == nil {
			r.sizes = map[string][]newSize{}
		}
		r.sizes[e.ID] = append(r.sizes[e.ID], newSize{
			Span:   ch.Resize.Span,
			quote:  ch.Resize.Quote,
			layout: ch.Resize.Layout,
			seed:   ch.Seed,
		})
		return out, nil
	}
	if ch.Spelling != nil {
		if r.spelling == nil {
			r.spelling = map[string]bool{}
		}
		r.spelling[ch.EntityID] = ch.Spelling.Enabled
		if ch.EntityID == "" {
			return tools.Fields{"ok": true}, nil
		}
		return out, nil
	}
	if ch.Outside {
		return r.saveNow(ch)
	}
	switch ch.Kind {
	case vault.OpKindCreate:
		action := VaultAction{Kind: ChangeKindCreateNote, Path: ch.Path}
		if ch.FileKind == vault.KindFolder {
			action.Kind = ChangeKindCreateFolder
		}
		out["path"] = ch.Path
		r.create(ch, ch.FileKind, action)
		if ch.FileKind == vault.KindNote {
			d := newDraft(vault.Document{Entry: r.entries[ch.EntityID], Text: ch.Text})
			d.Size = int64(len(ch.Text))
			r.drafts[ch.EntityID] = d
		}
		return out, nil
	case vault.OpKindAsset:
		out["path"] = ch.Path
		switch {
		case ch.Copy != nil:
			return out, r.copy(ch)
		case ch.Before.ID != "":
			return out, r.write(ch)
		}
		r.create(ch, vault.KindAsset, VaultAction{Kind: ChangeKindCreateFile, Path: ch.Path})
		d := newDraft(vault.Document{Entry: r.entries[ch.EntityID], Text: string(ch.Data)})
		d.Size = int64(len(ch.Data))
		r.drafts[ch.EntityID] = d
		r.setEntry(d.Entry)
		return out, nil
	case vault.OpKindEdit:
		if len(ch.Edits) == 0 {
			out["unchanged"] = true
		}
		sizes := len(r.sizes[e.ID])
		if err := r.edit(e.ID, ch.Edits); err != nil {
			return nil, err
		}
		if len(r.sizes[e.ID]) < sizes {
			out["sizeDropped"] = "A block that you gave another size is gone from the text. What took its place has its usual size."
		}
		return out, nil
	case vault.OpKindMove:
		out["path"] = ch.Path
		r.move(e, ch.Path)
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

// saveNow saves a file of the web or out of a ZIP at once, and for the same reasons as
// makePicture. savedNow tells later that it did.
func (r recorder) saveNow(ch *tools.Change) (tools.Fields, error) {
	if r.hang == nil {
		return nil, problem("unsupported", "Files can only be saved in a chat.")
	}
	data := ch.Data
	if ch.Kind == vault.OpKindCreate {
		data = []byte(ch.Text)
	}
	e, err := r.hang(ch.Path, data)
	if err != nil {
		return nil, err
	}
	r.put(e)
	return tools.Fields{"id": e.ID, "path": e.Path}, nil
}

func (c *changes) create(ch *tools.Change, kind vault.Kind, action VaultAction) {
	c.put(vault.Entry{ID: ch.EntityID, Path: ch.Path, Kind: kind})
	c.steps = append(c.steps, &step{action, ch.EntityID})
}

func (r recorder) edit(id string, edits []tools.Edit) error {
	for _, e := range edits {
		if spans := r.Editable(id); spans != nil && !slices.ContainsFunc(spans, func(s tools.Span) bool { return s.From <= e.From && e.To <= s.To }) {
			return problem("out_of_scope", "Change only the text that the owner selected.")
		}
	}
	d, err := r.draft(id)
	if err != nil {
		return err
	}
	if id == r.page && r.drawing != nil {
		return errMixed
	}
	d.apply(edits)
	if sizes := r.sizes[id]; len(sizes) > 0 {
		var kept []newSize
		for _, s := range sizes {
			if s.follow(edits, d.Text) {
				kept = append(kept, s)
			}
		}
		r.sizes[id] = kept
	}
	return nil
}

// write changes the text of an attachment.
func (r recorder) write(ch *tools.Change) error {
	if len(ch.Edits) == 0 {
		return nil
	}
	e := ch.Before.Entry
	d := r.drafts[e.ID]
	if d == nil {
		if _, back := r.older[e.ID]; back {
			return errGoesBack
		}
		d = newDraft(ch.Before)
		r.drafts[e.ID] = d
	}
	d.apply(ch.Edits)
	delete(r.older, e.ID) // The draft has more than the older version now.
	e.Size = d.Size
	r.setEntry(e)
	return nil
}

// copy makes an attachment from another one. A canvas or text file is copied with
// what the run changed in it.
func (r recorder) copy(ch *tools.Change) error {
	// The copy has the contents of a file that the owner shared by name only.
	if r.linkOnly[ch.Copy.ID] {
		r.linkOnly[ch.EntityID] = true
	}
	if tools.IsCanvas(ch.Copy.Path) && tools.IsCanvas(ch.Path) {
		from := *r.canvas(ch.Copy.ID)
		from.edits = slices.Clone(from.edits)
		r.create(ch, vault.KindAsset, VaultAction{Kind: ChangeKindCreateCanvas, Path: ch.Path, Entry: from.entry, Revision: from.revision})
		r.canvases[ch.EntityID] = &from
		return nil
	}
	source := r.source(ch.Copy.ID)
	original, ok := r.docs.Lookup(source.id)
	if !ok {
		return problem("not_saved", "This file is new. It can be copied in the next request.")
	}
	r.create(ch, vault.KindAsset, VaultAction{Kind: ChangeKindCopy, Path: ch.Path, Entry: &original, Revision: source.revision})
	e, _ := r.Lookup(ch.EntityID)
	e.Hash, e.Size = ch.Copy.Hash, ch.Copy.Size
	r.setEntry(e)
	r.sources[e.ID] = source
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

func (c *changes) move(e vault.Entry, to string) {
	if to == e.Path {
		return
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
}

// icon keeps the picture that a note gets as its icon. Nothing has to be done when it
// should have none and has none.
func (c *changes) icon(note string, icon vault.Icon) {
	delete(c.icons, note)
	if _, has := c.at(vault.IconPath(note)); has || len(icon.Data) > 0 {
		c.icons[note] = icon
	}
}

// writesFile tells whether the run makes a text file, which then gets all of its text at once.
func (c *changes) writesFile(id string) bool {
	return slices.ContainsFunc(c.steps, func(s *step) bool { return s.id == id && s.Kind == ChangeKindCreateFile })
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
	if page := c.entries[c.page]; c.thread != "" && (e.ID == page.ID || strings.HasPrefix(page.Path, e.Path+"/")) {
		return problem("own_page", "This comment is on that page, so your answer would go to the trash with it. The owner can ask for that in the chat.")
	}
	if made := c.made(e); made != nil && e.Kind != vault.KindFolder {
		// Nobody has seen it yet.
		c.steps = slices.DeleteFunc(c.steps, func(s *step) bool { return s.id == e.ID })
		c.deleteEntry(e.ID)
		delete(c.drafts, e.ID)
		return nil
	}
	c.steps = append(c.steps, &step{c.target(ChangeKindTrash, e), e.ID})
	c.change(e, func(e *vault.Entry) { e.Deleted, e.TrashGroup = true, group })
	return nil
}

func (c *changes) restore(e vault.Entry) error {
	if err := tools.Free(c.staged, e.Path, e.Kind, ""); err != nil {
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
		return r.goBack(e, ch.RestoreRevision)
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

// goBack gives an attachment the content of an older version, in place of what the run
// changed in it before.
func (r recorder) goBack(e vault.Entry, revision int64) error {
	f, then, err := r.docs.AssetVersion(e.ID, revision)
	if err != nil {
		return problem("not_found", "There is no such version. See history.")
	}
	defer f.Close()
	back := r.target(ChangeKindRestore, e)
	back.Revision = revision
	d, err := r.rewritten(e, f)
	if err != nil {
		return err
	}
	e.Hash, e.Size, e.Width, e.Height = then.Hash, then.Size, then.Width, then.Height
	if d == nil {
		delete(r.drafts, e.ID)
	} else {
		r.drafts[e.ID], e.Size = d, d.Size
	}
	r.setEntry(e)
	delete(r.canvases, e.ID)
	if delete(r.older, e.ID); then.Hash != back.Entry.Hash {
		r.older[e.ID] = back
	}
	return nil
}

// rewritten is an attachment with another text, as a change of the one that it has now. So
// more edits can follow, like in a note. There is no draft when one of both can't be edited.
func (r recorder) rewritten(e vault.Entry, with io.Reader) (*draft, error) {
	if !vault.TextPath(e.Path) {
		return nil, nil
	}
	after, editable, err := editableText(with)
	if err != nil || !editable {
		return nil, err
	}
	d := r.drafts[e.ID]
	if d == nil {
		f, now, err := r.saved(e.ID).open(r.docs)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		text, editable, err := editableText(f)
		if err != nil || !editable {
			return nil, err
		}
		e.Hash, e.Size, e.Revision = now.Hash, now.Size, now.Revision
		d = newDraft(vault.Document{Entry: e, Text: text})
	}
	// The byte order mark of a file stays as it is, like in every other edit.
	const mark = "\ufeff"
	after = strings.TrimPrefix(after, mark)
	if strings.HasPrefix(d.Text, mark) {
		after = mark + after
	}
	d.apply([]tools.Edit{tools.Difference(d.Text, after)})
	return d, nil
}

// editableText reads a text under the same limits as those of a note.
func editableText(f io.Reader) (text string, ok bool, err error) {
	data, err := io.ReadAll(io.LimitReader(f, vault.MaxNoteBytes+1))
	text = string(data)
	return text, len(data) <= vault.MaxNoteBytes && utf8.ValidString(text) && !strings.ContainsRune(text, 0), err
}

func (c *changes) discuss(e vault.Entry, ch *tools.Change) error {
	d, err := c.draft(e.ID)
	if err != nil {
		return err
	}
	t := *ch.Thread
	t.UpdatedAt = ch.EditedAt
	at := slices.IndexFunc(d.Threads, func(old vault.Thread) bool { return old.ID == t.ID })
	if at >= 0 && t.ID == c.thread && (ch.DeleteThread || len(t.Messages) > len(d.Threads[at].Messages)) {
		return problem("own_discussion", "You answer in this discussion. Your answer goes there by itself, and the owner can delete it.")
	}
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
		v = &canvas{revision: c.source(id).revision}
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
	call.Entry, call.Revision, call.Edits = v.entry, v.revision, v.edits
	return r.ask(r.call.Context, call)
}

func (r recorder) Draw(ch *tools.Change, edit tools.CanvasEdit) (tools.CanvasResult, tools.Fields, error) {
	v := &canvas{}
	if ch.Before.ID != "" {
		if err := r.readable(ch.Before.ID); err != nil {
			return tools.CanvasResult{}, nil, err
		}
		v = r.canvas(ch.Before.ID)
	}
	edits := append(slices.Clone(v.edits), edit)
	seen, err := r.ask(r.call.Context, tools.CanvasCall{Entry: v.entry, Revision: v.revision, Edits: edits, File: true})
	if err != nil {
		return seen, nil, err
	}
	v.edits, v.file = edits, seen.File
	if ch.Before.ID == "" {
		r.create(ch, vault.KindAsset, VaultAction{Kind: ChangeKindCreateCanvas, Path: ch.Path})
		r.canvases[ch.EntityID] = v
	} else if r.made(ch.Before.Entry) == nil && !slices.Contains(r.drawn, ch.Before.ID) {
		r.drawn = append(r.drawn, ch.Before.ID)
	}
	return seen, tools.Fields{}, nil
}

// proposal is everything for the browser to do.
func (c *changes) proposal() (edits []ProposedEdit, actions []VaultAction) {
	edits, steps := c.todo()
	if c.drawing != nil {
		edits = append(edits, *c.drawing)
	}
	for _, s := range steps {
		actions = append(actions, s.VaultAction)
	}
	return append(edits, c.resized()...), actions
}

// todo is all that the run changed and that the server can save, in the order in which
// it has to be done, with the edits of the page apart. The text of a note has to change
// before its file does, but only once it is out of the trash. A copy of an attachment is
// made before the original changes.
func (c *changes) todo() (edits []ProposedEdit, actions []step) {
	ids := make([]string, 0, len(c.drafts))
	for id := range c.drafts {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	// The edits of the notes that came back with something from the trash, or of all others.
	edit := func(with string) {
		for _, id := range ids {
			d := c.drafts[id]
			if len(d.edits) == 0 || d.Revision == 0 || d.Kind != vault.KindNote || c.returned[id] != with {
				continue
			}
			if id == c.page {
				edits = d.proposed()
				continue
			}
			entry := d.Entry
			entry.Deleted = with != ""
			if saved, ok := c.docs.Lookup(id); ok && c.moved {
				entry.Path = saved.Path // it moves later
			}
			actions = append(actions, step{VaultAction{Kind: ChangeKindEdit, Path: entry.Path, Entry: &entry, Edits: d.proposed()}, id})
		}
	}
	edit("")
	back := map[string]bool{}
	for _, s := range c.steps {
		switch s.Kind {
		case ChangeKindCreateNote, ChangeKindCreateFile:
			if d := c.drafts[s.id]; d != nil {
				s.Text = &d.Text
			}
		case ChangeKindCreateCanvas:
			s.Canvas = c.canvas(s.id).edits
		}
		actions = append(actions, *s)
		if s.Kind == ChangeKindRestore && !back[s.id] {
			back[s.id] = true
			edit(s.id)
		}
	}
	for _, id := range slices.Sorted(maps.Keys(c.icons)) {
		if e, ok := c.entries[id]; ok && !e.Deleted {
			action := c.target(ChangeKindIcon, e)
			action.Picture = c.icons[id].Data
			actions = append(actions, step{action, id})
		}
	}
	for _, id := range slices.Sorted(maps.Keys(c.older)) {
		action, e := c.older[id], c.entries[id]
		if e.Deleted {
			continue
		}
		action.Path = e.Path
		if v := c.canvases[id]; v != nil && len(v.edits) > 0 {
			action.Kind, action.Canvas = ChangeKindEditCanvas, v.edits
		}
		actions = append(actions, step{action, id})
	}
	for _, id := range c.drawn {
		_, back := c.older[id]
		if e, v := c.entries[id], c.canvas(id); !e.Deleted && !back && len(v.edits) > 0 {
			action := c.target(ChangeKindEditCanvas, e)
			action.Canvas = v.edits
			actions = append(actions, step{action, id})
		}
	}
	for _, id := range ids {
		d, e := c.drafts[id], c.entries[id]
		if e.Deleted {
			continue
		}
		if _, back := c.older[id]; e.Kind == vault.KindAsset && len(d.edits) > 0 && !back && !c.writesFile(id) {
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
	// Last, when the text is as the run left it.
	for _, id := range slices.Sorted(maps.Keys(c.folds)) {
		e, ok := c.entries[id]
		if !ok || e.Deleted {
			continue
		}
		action := c.target(ChangeKindFold, e)
		for _, section := range slices.Sorted(maps.Keys(c.folds[id])) {
			action.Folds = append(action.Folds, vault.Fold{Section: section, Turned: c.folds[id][section]})
		}
		actions = append(actions, step{action, id})
	}
	for _, id := range slices.Sorted(maps.Keys(c.sizes)) {
		if id == c.page {
			continue
		}
		e, ok := c.entries[id]
		if !ok || e.Deleted {
			continue
		}
		kept := c.computeSizes(id)
		if len(kept) == 0 {
			continue
		}
		action := c.target(ChangeKindResize, e)
		action.Sizes = kept
		actions = append(actions, step{action, id})
	}
	for _, id := range slices.Sorted(maps.Keys(c.spelling)) {
		enabled := c.spelling[id]
		if id == "" {
			actions = append(actions, step{VaultAction{Kind: ChangeKindSpelling, Spelling: &enabled}, ""})
			continue
		}
		e, ok := c.entries[id]
		if !ok || e.Deleted {
			continue
		}
		action := c.target(ChangeKindSpelling, e)
		action.Spelling = &enabled
		actions = append(actions, step{action, id})
	}
	return edits, actions
}
