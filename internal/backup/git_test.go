package backup

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A vault inside another repository, such as a checkout of this project, must
// never end up in it. Git looks for a repository in the parent folders when
// the vault's own is incomplete.
func TestIncompleteRepositoryNeverUsesTheEnclosingOne(t *testing.T) {
	for name, tc := range map[string]struct {
		dir  string
		ends bool
	}{
		"interrupted init is finished": {"vault/.git", true},
		"damaged history is reported":  {"vault/.git/objects", false},
	} {
		t.Run(name, func(t *testing.T) {
			outer := git{dir: t.TempDir()}
			run(t, outer, "init", "-q", "--template=", "-b", "main")
			write(t, outer.dir, "source.go", "package x")
			run(t, outer, "add", "source.go")
			run(t, outer, "commit", "-q", "-m", "source")
			head := run(t, outer, "rev-parse", "HEAD")
			root := filepath.Join(outer.dir, "data")
			if err := os.MkdirAll(filepath.Join(root, tc.dir), 0700); err != nil {
				t.Fatal(err)
			}
			write(t, root, "vault/private.md", "private")
			w := worker(t, root)

			err := w.Sync(t.Context(), false)

			if run(t, outer, "rev-parse", "HEAD") != head {
				t.Fatal("committed the vault to the enclosing repository")
			}
			if (err == nil) != tc.ends {
				t.Fatalf("sync: %v", err)
			}
			if tc.ends && run(t, w.repo, "show", "HEAD:private.md") != "private" {
				t.Fatal("no checkpoint in the vault's own repository")
			}
		})
	}
}

func TestTellsWhenGitCannotOpenTheRepository(t *testing.T) {
	w := worker(t, t.TempDir())
	syncNow(t, w, false)
	fails := func(why string) {
		t.Helper()
		if err := w.Sync(t.Context(), false); !errors.Is(err, errOpen) {
			t.Errorf("%s: %v", why, err)
		}
	}
	mine := w.repo
	w.repo = mine.with("GIT_TEST_ASSUME_DIFFERENT_OWNER=1")
	fails("the vault of another user")
	w.repo = mine
	t.Setenv("PATH", t.TempDir())
	fails("no Git")
	if err := os.RemoveAll(filepath.Join(w.repo.dir, ".git")); err != nil {
		t.Fatal(err)
	}
	fails("no Git and no repository")
}

// Some programs write a message as it is, in an encoding that they don't name.
func TestSubjectInAnotherEncodingCanBeShown(t *testing.T) {
	g := git{dir: t.TempDir()}
	run(t, g, "init", "-q", "--template=", "-b", "main")
	raw := "tree " + run(t, g, "write-tree") + "\nauthor A <a@example.org> 1 +0000\ncommitter A <a@example.org> 1 +0000\n\nEntw\xfcrfe\n"
	head, err := g.run(t.Context(), strings.NewReader(raw), "hash-object", "-t", "commit", "-w", "--stdin")
	if err != nil {
		t.Fatal(err)
	}
	commits, err := g.history(t.Context(), head)
	if err != nil || len(commits) != 1 || commits[0].Subject != "Entw\uFFFDrfe" {
		t.Fatalf("%q, %v", commits, err)
	}
}
