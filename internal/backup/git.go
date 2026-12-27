package backup

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

// Never inherit Git discovery, askpass, proxy, tracing or credential settings
// from the server. Network commands run in a fresh bare repo, not under the
// operator's local config (which could rewrite a URL or invoke a helper).
type git struct {
	dir string
	env []string
}

func (g git) with(vars ...string) git {
	g.env = append(slices.Clip(g.env), vars...)
	return g
}

func (g git) pipe(ctx context.Context, in io.Reader, out io.Writer, args ...string) error {
	cmd := exec.CommandContext(ctx, "git", append([]string{
		"--no-replace-objects",
		"-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
		"-c", "core.splitIndex=false", "-c", "commit.gpgSign=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false",
		"-c", "submodule.recurse=false", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always",
	}, args...)...)
	cmd.Dir = g.dir
	cmd.Env = append([]string{"PATH=" + os.Getenv("PATH"), "HOME=/dev/null", "LC_ALL=C", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_ATTR_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0", "GIT_ALLOW_PROTOCOL=https", "GIT_NO_LAZY_FETCH=1",
		// The vault can be inside another repository. Never fall back to it.
		"GIT_CEILING_DIRECTORIES=" + filepath.Dir(g.dir),
		"GIT_AUTHOR_NAME=Folio", "GIT_AUTHOR_EMAIL=folio@localhost", "GIT_COMMITTER_NAME=Folio", "GIT_COMMITTER_EMAIL=folio@localhost"}, g.env...)
	cmd.Stdin = in
	cmd.Stdout = out
	// Do not echo Git diagnostics: they may contain remote URLs and headers.
	cmd.WaitDelay = time.Second
	// Git transfers through helper processes, which outlive a killed parent and
	// would finish the upload unseen. Terminate the whole group instead.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM) }
	return cmd.Run()
}

func (g git) run(ctx context.Context, in io.Reader, args ...string) (string, error) {
	var b strings.Builder
	err := g.pipe(ctx, in, &b, args...)
	return strings.TrimSuffix(b.String(), "\n"), err
}

func exited(err error, code int) bool {
	var e *exec.ExitError
	return errors.As(err, &e) && e.ExitCode() == code
}

var (
	errGit    = errors.New("Git checkpoint failed; check the repository, disk space and permissions, then retry")
	errOpen   = errors.New("Git cannot open the repository of the vault; check that Git is installed and that the vault belongs to the user running Folio, then retry")
	errUnsafe = errors.New("Git tree contains private, unsupported or unsafe entries; use a clean private history")
)

// initialize creates the vault's repository. It also completes one whose
// creation was interrupted: Git makes the object folder last.
func (g git) initialize(ctx context.Context) error {
	dir := filepath.Join(g.dir, ".git")
	if st, err := os.Lstat(dir); err != nil && !errors.Is(err, os.ErrNotExist) || err == nil && !st.IsDir() {
		return errors.New("Git requires a standalone vault repository with a local .git directory")
	}
	if _, err := os.Lstat(filepath.Join(dir, "objects")); !errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if _, err := g.run(ctx, nil, "init", "--template=", "-b", "main", "--", "."); errors.Is(err, exec.ErrNotFound) {
		return errOpen
	} else if err != nil {
		return errGit
	}
	return nil
}

func (g git) current(ctx context.Context) (branch, head string, err error) {
	for _, state := range []string{"MERGE_HEAD", "REVERT_HEAD", "CHERRY_PICK_HEAD", "rebase-apply", "rebase-merge", "sequencer"} {
		if _, err := os.Lstat(filepath.Join(g.dir, ".git", state)); !errors.Is(err, os.ErrNotExist) {
			return "", "", errors.New("finish the active Git operation, then retry")
		}
	}
	ref, err := g.run(ctx, nil, "symbolic-ref", "-q", "HEAD")
	if err != nil && !exited(err, 1) {
		return "", "", errOpen
	}
	if !strings.HasPrefix(ref, "refs/heads/") {
		return "", "", errors.New("Git HEAD must be on a local branch before checkpointing")
	}
	branch = strings.TrimPrefix(ref, "refs/heads/")
	head, err = g.run(ctx, nil, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
	if err != nil && !exited(err, 1) {
		return "", "", errGit
	}
	return branch, head, nil
}

type object struct{ mode, oid string }
type tree map[string]object

func (g git) tree(ctx context.Context, rev string) (tree, error) {
	t := make(tree)
	if rev == "" {
		return t, nil
	}
	out, err := g.run(ctx, nil, "ls-tree", "-r", "-z", "--full-tree", rev)
	if err != nil {
		return nil, errGit
	}
	for row := range strings.SplitSeq(out, "\x00") {
		if row == "" {
			continue
		}
		meta, name, ok := strings.Cut(row, "\t")
		fields := strings.Fields(meta)
		if !ok || len(fields) != 3 {
			return nil, errUnsafe
		}
		t[name] = object{fields[0], fields[2]}
	}
	return t, nil
}

func (g git) ignored(ctx context.Context, names []string) (map[string]bool, error) {
	if len(names) == 0 {
		return nil, nil
	}
	var in bytes.Buffer
	for _, name := range names {
		in.WriteString(name)
		in.WriteByte(0)
	}
	out, err := g.run(ctx, &in, "check-ignore", "--no-index", "-z", "--stdin")
	if err != nil && !exited(err, 1) {
		return nil, errGit
	}
	ignored := map[string]bool{}
	for name := range strings.SplitSeq(out, "\x00") {
		if name != "" {
			ignored[name] = true
		}
	}
	return ignored, nil
}

func (g git) paths(ctx context.Context, head, checked string) ([]string, error) {
	if head == checked {
		return nil, nil
	}
	args := []string{"log", "--format=", "--raw", "--no-renames", "--no-show-signature", "-m", "-z", head}
	if checked != "" {
		args = append(args, "^"+checked)
	}
	out, err := g.run(ctx, nil, args...)
	if err != nil {
		return nil, errGit
	}
	seen := make(map[string]bool)
	paths := []string{}
	for out != "" {
		var meta, name string
		meta, out, _ = strings.Cut(out, "\x00")
		name, out, _ = strings.Cut(out, "\x00")
		fields := strings.Fields(strings.TrimPrefix(meta, ":"))
		if len(fields) != 5 {
			return nil, errUnsafe
		}
		for _, mode := range fields[:2] {
			if mode != "000000" && mode != "100644" && mode != "100755" {
				return nil, errUnsafe
			}
		}
		if seen[name] {
			continue
		}
		if !allowed(name) {
			return nil, errUnsafe
		}
		seen[name] = true
		paths = append(paths, name)
	}
	slices.Sort(paths)
	return paths, nil
}

func (g git) history(ctx context.Context, head string) ([]Commit, error) {
	out, err := g.run(ctx, nil, "log", "--first-parent", "--no-show-signature", "-n", "30", "--format=%H%x00%cI%x00%s", head)
	if err != nil {
		return nil, errGit
	}
	var entries []Commit
	for row := range strings.SplitSeq(out, "\n") {
		fields := strings.SplitN(row, "\x00", 3)
		if len(fields) == 3 {
			entries = append(entries, Commit{fields[0], fields[1], strings.ToValidUTF8(fields[2], "\uFFFD")})
		}
	}
	return entries, nil
}
