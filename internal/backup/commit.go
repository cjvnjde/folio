package backup

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// changes lists what is different in files. A deletion is represented by a zero mode
// and a zero object of the repo's hash width.
func changes(prev, files tree) tree {
	delta := tree{}
	for name, old := range prev {
		if _, ok := files[name]; !ok {
			delta[name] = object{"0", strings.Repeat("0", len(old.oid))}
		}
	}
	for name, obj := range files {
		if obj != prev[name] {
			delta[name] = obj
		}
	}
	return delta
}

// update writes the changes to the index, except for the names in stage. Deletions go
// first, so that a folder can take the place of a file.
func (g git) update(ctx context.Context, delta tree, stage map[string]bool) error {
	var in bytes.Buffer
	for _, remove := range []bool{true, false} {
		for name, obj := range delta {
			if (obj.mode == "0") == remove && !stage[name] {
				fmt.Fprintf(&in, "%s %s\t%s%c", obj.mode, obj.oid, name, 0)
			}
		}
	}
	if in.Len() > 0 {
		if _, err := g.run(ctx, &in, "update-index", "-z", "--index-info"); err != nil {
			return errGit
		}
	}
	return nil
}

// commit records the changes on top of head, and of second in a merge, and moves the
// branch there. The index of the user has no part in it.
func (w *Worker) commit(ctx context.Context, branch, head, second string, delta tree) (string, error) {
	g := w.repo
	work, err := os.MkdirTemp(w.state, "git-index-")
	if err != nil {
		return "", errGit
	}
	defer os.RemoveAll(work)
	isolated := g.with("GIT_INDEX_FILE=" + filepath.Join(work, "index"))
	if head != "" {
		if _, err := isolated.run(ctx, nil, "read-tree", head); err != nil {
			return "", errGit
		}
	}
	if err := isolated.update(ctx, delta, nil); err != nil {
		return "", err
	}
	treeID, err := isolated.run(ctx, nil, "write-tree")
	if err != nil {
		return "", errGit
	}
	tip := second
	if same, err := g.continues(ctx, head, second, treeID); err != nil {
		return "", err
	} else if !same {
		args := []string{"commit-tree", treeID}
		message := "Workspace checkpoint"
		if head != "" {
			args = append(args, "-p", head)
		}
		if second != "" {
			args = append(args, "-p", second)
			message = "Integrate remote workspace"
		}
		if tip, err = g.run(ctx, nil, append(args, "-m", message)...); err != nil {
			return "", errGit
		}
	}
	if err := g.publish(ctx, branch, head, tip, delta); err != nil {
		return "", err
	}
	return tip, nil
}

// continues tells whether the commit of the remote comes after ours and has the same
// files as the vault now. Then the branch takes it over. A merge without a change
// would be news to another Folio at the same remote, which would answer with one of
// its own, and so on without an end.
func (g git) continues(ctx context.Context, head, second, treeID string) (bool, error) {
	if second == "" {
		return false, nil
	}
	theirs, err := g.run(ctx, nil, "rev-parse", "--verify", second+"^{tree}")
	if err != nil {
		return false, errGit
	}
	if theirs != treeID {
		return false, nil
	}
	_, err = g.run(ctx, nil, "merge-base", "--is-ancestor", head, second)
	if err != nil && !exited(err, 1) {
		return false, errGit
	}
	return err == nil, nil
}

// Preserve the user's staged entries, including an alternate staged version
// of a file we just checkpointed. Never use the real index as the commit tree.
func (g git) publish(ctx context.Context, branch, head, tip string, delta tree) error {
	index := filepath.Join(g.dir, ".git", "index")
	lock, err := os.OpenFile(index+".lock", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return errors.New("Git index locked; finish any active Git operation and retry")
	}
	published := false
	defer func() {
		if !published {
			os.Remove(lock.Name())
		}
	}()
	f, err := os.Open(index)
	exists := err == nil
	if exists {
		_, err = io.Copy(lock, f)
		f.Close()
	} else if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	if closeErr := lock.Close(); err != nil || closeErr != nil {
		return errGit
	}
	current, _, err := g.current(ctx)
	if err != nil || current != branch {
		return errGit
	}
	prepared := g.with("GIT_INDEX_FILE=" + lock.Name())
	if exists {
		args := []string{"ls-files", "-z", "--cached"}
		if head != "" {
			args = []string{"diff-index", "--cached", "--no-ext-diff", "--name-only", "--no-renames", "-z", head, "--"}
		}
		out, err := g.run(ctx, nil, args...)
		if err != nil {
			return errGit
		}
		stage := map[string]bool{}
		for name := range strings.SplitSeq(out, "\x00") {
			stage[name] = true
		}
		if err := prepared.update(ctx, delta, stage); err != nil {
			return err
		}
	} else {
		// Git treats an empty index file as corrupt. Copy a fully formed
		// temporary index into the held lock instead.
		data, err := os.MkdirTemp(filepath.Dir(index), "folio-")
		if err != nil {
			return errGit
		}
		defer os.RemoveAll(data)
		p := filepath.Join(data, "index")
		if _, err := g.with("GIT_INDEX_FILE="+p).run(ctx, nil, "read-tree", tip); err != nil {
			return errGit
		}
		if err := os.Rename(p, lock.Name()); err != nil {
			return errGit
		}
	}
	if _, err := g.run(ctx, nil, "update-ref", "-m", "Folio checkpoint", "refs/heads/"+branch, tip, head); err != nil {
		return errGit
	}
	if err := os.Rename(lock.Name(), index); err != nil {
		return errGit
	}
	published = true
	return nil
}
