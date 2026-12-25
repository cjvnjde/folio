package vault

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestIndependentMovesAndDiskEdit(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "hello\nworld")
	x := op("n", "move", "x", 10, 1)
	x.Path = "nested/note.md"
	apply(t, s, x)
	y := op("n", "move", "y", 9, 1)
	y.Path = "renamed.md"
	r := apply(t, s, y)
	if r.Path != "nested/renamed.md" {
		t.Fatal(r.Path)
	}
	if err := os.WriteFile(filepath.Join(dir, "vault", r.Path), []byte("goodbye\nworld"), 0600); err != nil {
		t.Fatal(err)
	}
	z := op("n", "edit", "z", 11, r.Revision)
	z.Text = "hello\nEarth"
	z.Strict = true
	if _, err := s.Apply(z); !errors.Is(err, ErrStale) {
		t.Fatalf("agent failed to detect terminal save: %v", err)
	}
	z.Strict = false
	if r := apply(t, s, z); r.Text != "goodbye\nEarth" {
		t.Fatal(r.Text)
	}
}

func TestConcurrentFolderCycleUsesSameRootInEitherOrder(t *testing.T) {
	for _, first := range []string{"a", "b"} {
		t.Run(first, func(t *testing.T) {
			s := testStore(t, t.TempDir())
			for _, name := range []string{"a", "b"} {
				o := op(name, "create", "x", 7, 0)
				o.FileKind, o.Path = "folder", name
				apply(t, s, o)
			}
			a, b := op("a", "move", "x", 10, 1), op("b", "move", "y", 11, 1)
			a.Path, b.Path = "b/a", "a/b"
			if first == "a" {
				apply(t, s, a)
				apply(t, s, b)
			} else {
				apply(t, s, b)
				apply(t, s, a)
			}
			tree, _ := s.Tree()
			if len(tree) != 2 || tree[0].ID != "a" || tree[0].Path != "a" || tree[1].Path != "a/b" {
				t.Fatalf("broken cycle: %+v", tree)
			}
		})
	}
}

func TestLaterChildEditSurvivesParentDeletion(t *testing.T) {
	for _, first := range []string{"trash", "edit"} {
		t.Run(first, func(t *testing.T) {
			s := testStore(t, t.TempDir())
			create(t, s, "n", "work/n.md", "draft")
			create(t, s, "other", "work/other.md", "unrelated")
			tree, _ := s.Tree()
			var trash Operation
			for _, e := range tree {
				if e.Path == "work" {
					trash = op(e.ID, "trash", "X", 10, e.Revision)
				}
			}
			edit := op("n", "edit", "Y", 11, 1)
			edit.Text = "kept"
			if first == "trash" {
				apply(t, s, trash)
				apply(t, s, edit)
			} else {
				apply(t, s, edit)
				apply(t, s, trash)
			}
			if d, err := s.Read("n"); err != nil || d.Path != "work/n.md" || d.Text != "kept" {
				t.Fatalf("missing child: %+v %v", d, err)
			}
			if _, err := s.Read("other"); !errors.Is(err, ErrNotFound) {
				t.Fatal("unrelated sibling was restored")
			}
		})
	}
}

func TestRepeatedFolderTrashKeepsNewOccupantAndOriginalRestoreGroup(t *testing.T) {
	s := testStore(t, t.TempDir())
	folder := op("old", "create", "A", 7, 0)
	folder.FileKind, folder.Path = "folder", "Projects"
	apply(t, s, folder)
	create(t, s, "original", "Projects/Work/Note.md", "original")
	create(t, s, "separate", "Projects/Separate.md", "separate")
	// Even devices which reuse a timestamp and sequence have distinct operations.
	apply(t, s, op("separate", "trash", "A", 9, 1))
	apply(t, s, op("old", "trash", "A", 9, 1))

	replacement := op("replacement", "create", "B", 10, 0)
	replacement.Path, replacement.Text = "Projects/Work/Note.md", "new work"
	apply(t, s, replacement)
	// Another device also trashed the original folder before syncing.
	repeated := apply(t, s, op("old", "trash", "C", 11, 1))
	original, _ := s.Lookup("original")
	separate, _ := s.Lookup("separate")
	if repeated.TrashGroup == "" || original.TrashGroup != repeated.TrashGroup || separate.TrashGroup == repeated.TrashGroup {
		t.Fatalf("incorrect trash groups: %+v %+v %+v", repeated.Entry, original, separate)
	}
	if got, err := s.Read("replacement"); err != nil || got.Path != replacement.Path || got.Text != replacement.Text {
		t.Fatalf("repeat trash affected a different folder: %+v %v", got, err)
	}
	restored := apply(t, s, op("old", "restore", "A", 12, repeated.Revision))
	if got, err := s.Read("original"); err != nil || got.TrashGroup != "" || restored.TrashGroup != "" || got.Path != restored.Path+"/Work/Note.md" || got.Text != "original" {
		t.Fatalf("lost original restore group: %+v %v", got, err)
	}
	if _, err := s.Read("separate"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("restored independently deleted note: %v", err)
	}
	if got, err := s.Read("replacement"); err != nil || got.Path != replacement.Path {
		t.Fatalf("restore displaced new folder: %+v %v", got, err)
	}
}

// An agent names the folders as they are now, so a folder that had the name before
// is another one. A device that was offline means the folder that it saw.
func TestStrictMoveDoesNotFollowAFormerFolderName(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "offline", "offline.md", "text")
	create(t, s, "agent", "agent.md", "text")
	createFolder(t, s, "inbox", "Inbox")
	rename := op("inbox", "move", "A", 9, 1)
	rename.Path = "Inbox (old)"
	apply(t, s, rename)

	late := op("offline", "move", "B", 10, 1)
	late.Path = "Inbox/offline.md"
	if got := apply(t, s, late).Path; got != "Inbox (old)/offline.md" {
		t.Fatalf("the move of an offline device went to %q", got)
	}
	strict := op("agent", "move", "agent", 11, 1)
	strict.Path, strict.Strict, strict.Source = "Inbox/agent.md", true, SourceMCP
	if got := apply(t, s, strict).Path; got != "Inbox/agent.md" {
		t.Fatalf("a strict move to Inbox/agent.md went to %q", got)
	}
	if got := livePaths(s); got != "Inbox Inbox (old) Inbox (old)/offline.md Inbox/agent.md" {
		t.Fatal(got)
	}
}
