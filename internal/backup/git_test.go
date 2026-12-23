package backup

import (
	"os"
	"path/filepath"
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
