package backup

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"

	"folio/internal/vault"
)

var errImport = errors.New("could not apply remote changes; check vault storage and remote paths or comments, then retry")

// integrate brings the changes from the common commit to the remote's tip into
// the vault. proposal.go reads and checks them, plan.go decides on the steps,
// and only then does the first one change anything.
func (w *Worker) integrate(ctx context.Context, dir, base, tip string) error {
	stage, err := os.MkdirTemp(dir, "incoming-")
	if err != nil {
		return errImport
	}
	defer os.RemoveAll(stage)
	p, files, err := w.propose(ctx, stage, base, tip)
	if err != nil {
		return err
	}
	steps, err := p.plan(w.store)
	if err != nil {
		return err
	}
	for _, s := range steps {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := w.applyStep(s, files, tip); err != nil {
			return err
		}
	}
	return nil
}

func (w *Worker) propose(ctx context.Context, stage, base, tip string) (proposal, candidates, error) {
	fail := func(err error) (proposal, candidates, error) { return proposal{}, candidates{}, err }
	a, err := w.repo.tree(ctx, base)
	if err != nil {
		return fail(err)
	}
	b, err := w.repo.tree(ctx, tip)
	if err != nil {
		return fail(err)
	}
	for _, files := range []tree{a, b} {
		if err := w.repo.validateTree(ctx, files); err != nil {
			return fail(err)
		}
	}
	files, err := w.repo.materialize(ctx, stage, a, b)
	if err != nil {
		return fail(err)
	}
	p := proposal{local: map[string]vault.Entry{}}
	paths := map[string]string{}
	entries, _ := w.store.Tree()
	for _, e := range entries {
		p.local[e.ID] = e
		if !e.Deleted {
			paths[e.Path] = e.ID
		}
	}
	if p.before, err = files.catalog(a, catalog{}, paths, base); err != nil {
		return fail(err)
	}
	// Name files without an ID after the common commit, not the tip: an import
	// that starts over for a newer tip must find the same IDs again.
	if p.after, err = files.catalog(b, p.before, nil, base); err != nil {
		return fail(err)
	}
	var folders []string
	for _, e := range p.after.items {
		if e.Kind == vault.KindFolder {
			folders = append(folders, e.Path)
		}
	}
	if ignored, err := w.repo.ignored(ctx, folders); err != nil || len(ignored) > 0 {
		return fail(errUnsafe)
	}
	if p.times, err = w.repo.editTimes(ctx, base, tip); err != nil {
		return fail(err)
	}
	return p, files, nil
}

// applyStep runs one step as an operation of the vault. Its key depends only on
// the remote's commit, so an import that starts over doesn't repeat a change.
func (w *Worker) applyStep(s step, files candidates, tip string) error {
	// The notes in it that the remote also deleted are in the trash by now. What
	// is left was added or changed here, or is still in the remote tree: trashing
	// the folder would take it along.
	if s.kind == vault.OpKindTrash && s.entry.Kind == vault.KindFolder && w.occupied(s.entry.ID) {
		return nil
	}
	var thread string
	if s.thread != nil {
		thread = s.thread.ID
	}
	key := digest(tip, s.entry.ID, string(s.kind), thread)
	op := vault.Operation{
		OpID: "git-" + key, RequestHash: key, Source: vault.SourceGit,
		DeviceID: "git-" + tip + "-" + s.entry.ID, DeviceSequence: s.sequence,
		Kind: s.kind, FileKind: s.entry.Kind, EntityID: s.entry.ID, Path: s.entry.Path,
		EditedAt: s.at, BaseRevision: s.base,
		Thread: s.thread, DeleteThread: s.removed,
	}
	if s.file.oid != "" {
		content, err := files.read(s.file)
		if err != nil {
			return err
		}
		switch text := string(content); s.kind {
		case vault.OpKindAsset:
			op.Data = content
		case vault.OpKindThread:
			op.BaseText = &text // where the discussion's passage is
		default:
			op.Text = text
		}
	}
	if s.was.oid != "" {
		content, err := files.read(s.was)
		if err != nil {
			return err
		}
		text := string(content)
		op.BaseText = &text
	}
	if _, err := w.store.Apply(op); errors.Is(err, vault.ErrRejected) {
		return fmt.Errorf("could not apply remote changes: %w", err)
	} else if err != nil {
		return errImport
	}
	return nil
}

// occupied reports whether a folder has live entries.
func (w *Worker) occupied(id string) bool {
	folder, ok := w.store.Lookup(id)
	if !ok || folder.Deleted {
		return false
	}
	entries, _ := w.store.Tree()
	return slices.ContainsFunc(entries, func(e vault.Entry) bool {
		return !e.Deleted && strings.HasPrefix(e.Path, folder.Path+"/")
	})
}
