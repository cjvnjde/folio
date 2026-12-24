package backup

import (
	"path"
	"slices"
	"strings"
	"time"

	"folio/internal/vault"
)

// proposal is what an import is decided on: what the remote did since the common
// commit, and what the vault has at the start. Nothing in it changes while the
// import runs.
type proposal struct {
	before, after catalog                // at the common commit and at the remote's
	local         map[string]vault.Entry // by ID, with the trash
	times         map[string]time.Time   // see editTimes
}

// step is one operation of an import.
type step struct {
	kind     vault.OpKind
	entry    item      // as the remote has it, or had it before deleting it
	at       time.Time // when the remote made the change
	base     int64     // the vault's revision that the remote started from
	sequence int64     // counts the steps of an entry from one

	file object // the entry's content at the remote
	was  object // the text that an edit started from
	// thread is a discussion to save, or to delete.
	thread  *vault.Thread
	removed bool
}

// history is the part of the vault's past that a plan depends on.
type history interface {
	Purged(id string) (bool, error)
	History(id string, before int64, limit int) ([]vault.Revision, error)
}

// plan lists the steps in the order they have to happen. It turns a proposal
// down as a whole, before anything has changed.
func (p proposal) plan(past history) ([]step, error) {
	var changed, deleted []item
	for id, now := range p.after.items {
		old, here := p.before.items[id], p.local[id]
		if old.ID != "" && old.Kind != now.Kind || here.ID != "" && here.Kind != now.Kind {
			return nil, errUnsafe
		}
		if old.Path == now.Path && p.before.files[old.Path] == p.after.files[now.Path] && !p.discussed(id) {
			continue
		}
		// A remote branch can still contain a version predating a permanent
		// deletion. Keep its history, not a new live copy.
		if here.ID == "" {
			purged, err := past.Purged(id)
			if err != nil {
				return nil, errImport
			}
			if purged {
				continue
			}
		}
		changed = append(changed, now)
	}
	for id, old := range p.before.items {
		if p.after.items[id].ID == "" && p.local[id].ID != "" {
			deleted = append(deleted, old)
		}
	}
	// Parent folders precede children; deletes run from leaves upwards. Files
	// precede the notes that show them: a note that comes first would take an older
	// file of that name out of the vault's trash.
	slices.SortFunc(changed, func(a, b item) int {
		if note := a.Kind == vault.KindNote; note != (b.Kind == vault.KindNote) {
			if note {
				return 1
			}
			return -1
		}
		return strings.Compare(a.Path, b.Path)
	})
	slices.SortFunc(deleted, func(a, b item) int { return strings.Compare(b.Path, a.Path) })

	var steps []step
	for _, now := range changed {
		steps = append(steps, p.update(now, p.baseRevision(past, now.ID))...)
	}
	for _, old := range deleted {
		steps = append(steps, step{kind: vault.OpKindTrash, entry: old, at: p.committed(old.Path), base: p.baseRevision(past, old.ID), sequence: 1})
	}
	return steps, nil
}

// update lists the steps for an entry that the remote added or changed.
func (p proposal) update(now item, base int64) []step {
	old, here := p.before.items[now.ID], p.local[now.ID]
	change := step{entry: now, at: now.UpdatedAt, base: base}
	if now.UpdatedAt.IsZero() || now.UpdatedAt.Equal(old.UpdatedAt) {
		change.at = p.committed(now.Path)
	}
	// The common commit does not have this file, but the vault knows it. Either
	// the remote brought it back from the trash, or an import that was
	// interrupted has already created it.
	known := old.ID == "" && here.ID != ""
	if t := p.times[now.Path]; known && t.After(change.at) {
		// Bringing a file back restores its old edit time as well. The commit
		// that did it is what has to be later than the deletion.
		change.at = t
	}

	var steps []step
	add := func(kind vault.OpKind, s step) {
		s.kind, s.sequence = kind, int64(len(steps)+1)
		steps = append(steps, s)
	}
	if known && here.Deleted {
		add(vault.OpKindRestore, change)
	}
	if known && here.Path != now.Path || !known && here.ID != "" && old.Path != now.Path && !p.carried(old, now) {
		add(vault.OpKindMove, change)
	}
	p.write(now, change, known, add)
	p.discuss(now, change, add)
	return steps
}

// write adds the step that creates an entry or saves its new content.
func (p proposal) write(now item, change step, known bool, add func(vault.OpKind, step)) {
	here := p.local[now.ID]
	was := p.before.files[p.before.items[now.ID].Path]
	if now.Kind == vault.KindFolder {
		if here.ID == "" {
			add(vault.OpKindCreate, change)
		}
		return
	}
	change.file = p.after.files[now.Path]
	if here.ID != "" && (known && here.Hash == now.Hash || !known && was.oid == change.file.oid) {
		return
	}
	switch {
	case now.Kind == vault.KindAsset:
		if here.ID != "" {
			// Without a common revision, the later content wins unless the
			// first one was never replaced.
			change.base = max(change.base, 1)
		}
		add(vault.OpKindAsset, change)
	case here.ID == "":
		add(vault.OpKindCreate, change)
	default:
		if !known {
			change.was = was
		}
		add(vault.OpKindEdit, change)
	}
}

// discuss adds a step for each discussion of a note, if any of them changed.
func (p proposal) discuss(now item, change step, add func(vault.OpKind, step)) {
	if !p.discussed(now.ID) {
		return
	}
	left := map[string]bool{}
	for _, thread := range p.after.threads[now.ID] {
		left[thread.ID] = true
		s := change
		s.thread, s.file = &thread, p.after.files[now.Path]
		if !thread.UpdatedAt.IsZero() {
			s.at = thread.UpdatedAt
		}
		add(vault.OpKindThread, s)
	}
	for _, thread := range p.before.threads[now.ID] {
		if !left[thread.ID] {
			s := change
			s.thread, s.removed = &thread, true
			add(vault.OpKindThread, s)
		}
	}
}

// discussed reports whether the remote changed the discussions of a note.
func (p proposal) discussed(id string) bool {
	return p.before.files[threadName(id)] != p.after.files[threadName(id)]
}

// committed estimates when the remote changed a path that has no edit time of
// its own: with its latest commit, or else with the latest of all.
func (p proposal) committed(name string) time.Time {
	for _, name := range []string{name, manifestName} {
		if t := p.times[name]; !t.IsZero() {
			return t
		}
	}
	return p.times[""]
}

// carried reports whether an entry has a new path only because its folder
// moved. Moving the folder moves it along, to wherever that folder ends up.
func (p proposal) carried(old, now item) bool {
	was, is := p.before.paths[path.Dir(old.Path)], p.after.paths[path.Dir(now.Path)]
	return was != "" && was == is && path.Base(old.Path) == path.Base(now.Path)
}

// baseRevision finds the vault's revision of an entry as the common commit has
// it. It is zero if there is none: Git supplies the exact base text for notes.
func (p proposal) baseRevision(past history, id string) int64 {
	old, here := p.before.items[id], p.local[id]
	if old.ID == "" || here.ID == "" {
		return 0
	}
	matches := func(e vault.Entry) bool { return !e.Deleted && e.Hash == old.Hash && e.Path == old.Path }
	if matches(here) {
		return here.Revision
	}
	for before := here.Revision; ; {
		page, err := past.History(id, before, 100)
		if err != nil || len(page) == 0 {
			return 0
		}
		for _, r := range page {
			if matches(r.Entry) {
				return r.Revision
			}
		}
		before = page[len(page)-1].Revision
	}
}
