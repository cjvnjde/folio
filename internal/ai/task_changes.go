package ai

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"folio/internal/sheet"
	"folio/internal/templates"
	"folio/internal/tools"
	"folio/internal/vault"
)

// target is the page or folder of a scheduled task, the only place that it can
// change.
type target struct {
	path  string
	page  bool
	entry vault.Entry // empty while there is nothing at the path
}

func (t target) holds(name string) bool {
	if t.page {
		return name == t.path
	}
	// The next run would follow what it writes into a project note.
	return name != t.path && tools.Inside(t.path, name) && !templates.Followed(name)
}

// limited are the changes of a scheduled run. Like those of a message they are
// kept until the run is over, but only new text in the target is possible, also in
// sheets: no deleting, moving, comments or drawing.
type limited struct {
	recorder
	target target
}

func (l limited) refusal() error {
	what := "the page " + l.target.path
	if !l.target.page {
		what = "what is in the folder " + l.target.path + ", but no project notes"
	}
	return problem("out_of_scope", "This task can only change "+what+". Do the rest of the instruction, and say what is not done.")
}

func (l limited) Begin(tool string, args any, on tools.Target) (*tools.Change, tools.Fields, error) {
	ch, out, err := l.recorder.Begin(tool, args, on)
	if err == nil && on.State != tools.Absent && !l.target.holds(ch.Before.Path) {
		return nil, nil, l.refusal()
	}
	return ch, out, err
}

func (l limited) Apply(ch *tools.Change) (tools.Fields, error) {
	switch ch.Kind {
	case vault.OpKindEdit:
	case vault.OpKindAsset:
		if !sheet.Is(ch.Path) || ch.Copy != nil || ch.Outside {
			return nil, problem("unsupported", "A scheduled task can only write notes and sheets.")
		}
		if !l.target.holds(ch.Path) {
			return nil, l.refusal()
		}
	case vault.OpKindCreate:
		if !l.target.holds(ch.Path) || l.target.page && ch.FileKind != vault.KindNote {
			return nil, l.refusal()
		}
	default:
		return nil, problem("unsupported", "A scheduled task can only write notes and sheets.")
	}
	if ch.Kind == vault.OpKindEdit || ch.FileKind == vault.KindNote {
		if words := wordsIn(ch.Text); words != wordsIn(ch.Before.Text) && !l.fromTemplate(ch, words) {
			return nil, problem("out_of_scope", "A scheduled task can't add, change or remove the property instructions, because the next run and the assistant would follow what it says. Keep it exactly as it is, and leave it out of a new note.")
		}
	}
	return l.recorder.Apply(ch)
}

// fromTemplate tells whether a new note has the instructions that the owner wrote in the
// template of its folder.
func (l limited) fromTemplate(ch *tools.Change, words string) bool {
	if ch.Kind != vault.OpKindCreate {
		return false
	}
	t, ok := templates.For(templates.List(l.staged, func(string) bool { return true }), ch.Path)
	return ok && words == wordsIn(t.Text(l.staged, ch.Path, l.call.Now))
}

func (l limited) Look(tools.CanvasCall) (tools.CanvasResult, error) {
	return tools.CanvasResult{}, tools.ErrNoAnswer
}

func (l limited) Draw(*tools.Change, tools.CanvasEdit) (tools.CanvasResult, tools.Fields, error) {
	return tools.CanvasResult{}, nil, tools.ErrNoAnswer
}

// keep saves the changes of a scheduled run in the vault, each note with one
// operation. An operation goes on from the text that the run saw, so it merges
// with what was written since, also with edits that a browser still has to send.
// It returns the IDs of the notes that it saved, also if another one fails.
func (s *Service) keep(w *work, task string, now time.Time) (pages []string, err error) {
	made := 0
	apply := func(op vault.Operation) error {
		if made == 0 {
			// From here on, a run that never ends can have changed notes.
			if err := s.markSaving(task); err != nil {
				return err
			}
		}
		made++
		op.OpID = fmt.Sprintf("%s-%d", w.ID, made)
		op.DeviceID, op.DeviceSequence, op.EditedAt = "task-"+task, now.UnixMicro()+int64(made), s.tasks.now().UTC()
		if op.BaseRevision > 0 {
			op.EditedAt = now.UTC() // What the owner wrote since the run began is newer.
		}
		op.Source = vault.SourceTask
		_, err := s.tasks.apply(op)
		if err == nil {
			return nil
		}
		text := op.Path + " could not be saved. Something else is there, or changed at the same time."
		if !errors.Is(err, vault.ErrRejected) && !errors.Is(err, vault.ErrStale) && !errors.Is(err, vault.ErrNotFound) {
			text = op.Path + " could not be saved: " + err.Error()
		}
		if made > 1 {
			text += " Other changes of this run were saved."
		}
		return errors.New(text)
	}
	folder := w.target.path
	if w.target.page {
		folder = "" // The operation names the page.
	} else if len(w.steps) > 0 && w.target.entry.ID == "" {
		if _, there := s.at(folder); !there {
			if err := apply(vault.Operation{Kind: vault.OpKindCreate, FileKind: vault.KindFolder, EntityID: w.ID, Path: folder}); err != nil {
				return nil, err
			}
		}
	}
	for _, step := range w.steps {
		op := vault.Operation{Kind: vault.OpKindCreate, EntityID: step.id, Path: step.Path}
		// Not beside a file that came there meanwhile.
		op.Strict, op.RestrictedFolder = true, folder
		switch step.Kind {
		case ChangeKindCreateFolder:
			op.FileKind = vault.KindFolder
		case ChangeKindCreateNote:
			op.FileKind, op.Text = vault.KindNote, w.drafts[step.id].Text
		case ChangeKindCreateFile:
			op.Kind, op.Data = vault.OpKindAsset, []byte(w.drafts[step.id].Text)
		default:
			return pages, errVault
		}
		if !w.target.holds(op.Path) {
			return pages, errVault
		}
		if err := apply(op); err != nil {
			return pages, err
		}
		if op.FileKind == vault.KindNote {
			pages = append(pages, step.id)
		}
	}
	for _, d := range w.edited() {
		e, ok := s.docs.Lookup(d.ID)
		if !ok || e.Deleted || !w.target.holds(e.Path) {
			return pages, fmt.Errorf("%s was moved or deleted during the run.", d.Path)
		}
		op := vault.Operation{Kind: vault.OpKindEdit, EntityID: d.ID, Path: d.Path, Text: d.Text, BaseRevision: d.Revision, BaseText: &d.saved}
		if d.Kind == vault.KindAsset {
			op.Kind, op.Text, op.BaseText, op.Data = vault.OpKindAsset, "", nil, []byte(d.Text)
		}
		op.RestrictedFolder = folder
		if err := apply(op); err != nil {
			return pages, err
		}
		if d.Kind == vault.KindNote {
			pages = append(pages, d.ID)
		}
	}
	return pages, nil
}

// at is what is saved at a path.
func (s *Service) at(name string) (vault.Entry, bool) {
	tree, _ := s.docs.Tree()
	for _, e := range tree {
		if !e.Deleted && e.Path == name {
			return e, true
		}
	}
	return vault.Entry{}, false
}

// prepared are the paths of the scheduled tasks that a message of the owner wrote
// or changed. The chat shows them, and offers to turn on those that are off.
func (s *staged) prepared() []string {
	var list []string
	for _, d := range s.tasksWritten() {
		list = append(list, s.entries[d.ID].Path)
	}
	slices.Sort(list)
	return list
}

func (s *staged) tasksWritten() []*draft {
	var list []*draft
	for id, d := range s.drafts {
		e := s.entries[id]
		if _, ok := templates.TaskIn(e.Path, d.Text); ok && !e.Deleted && (d.Revision == 0 || len(d.edits) > 0) {
			list = append(list, d)
		}
	}
	return list
}

// edited are the notes that were there before and have other text now.
func (s *staged) edited() []*draft {
	var list []*draft
	for _, d := range s.drafts {
		if d.Revision > 0 && len(d.edits) > 0 {
			list = append(list, d)
		}
	}
	slices.SortFunc(list, func(a, b *draft) int { return strings.Compare(a.Path, b.Path) })
	return list
}
