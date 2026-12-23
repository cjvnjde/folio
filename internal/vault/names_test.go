package vault

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func livePaths(s *Store) string {
	var out []string
	entries, _ := s.Tree()
	for _, e := range entries {
		if !e.Deleted {
			out = append(out, e.Path)
		}
	}
	return strings.Join(out, " ")
}

// macOS refuses names with characters that Unicode has not assigned yet.
func TestNameThatTheDiskRefuses(t *testing.T) {
	s := testStore(t, t.TempDir())
	note := op("n", "create", "A", 10, 0)
	note.Path, note.Text = "\u0378.md", "text"
	if _, err := s.Apply(note); err == nil {
		t.Skip("this file system stores any name")
	} else if !errors.Is(err, ErrRejected) {
		t.Fatal(err)
	}
	if create(t, s, "other", "other.md", "still saves"); livePaths(s) != "other.md" {
		t.Fatal(livePaths(s))
	}
}

func TestRenameThatOnlyChangesCase(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "work/plan.md", "text")
	rename := op("n", "move", "A", 9, 1)
	rename.Path = "work/Plan.md"
	apply(t, s, rename)
	tree, _ := s.Tree()
	folder := op(tree[0].ID, "move", "A", 10, tree[0].Revision)
	folder.Path = "Work"
	apply(t, s, folder)
	create(t, s, "other", "other.md", "")
	if got := livePaths(s); got != "Work other.md Work/Plan.md" {
		t.Fatal(got)
	}
	names, err := os.ReadDir(filepath.Join(dir, "vault/Work"))
	if err != nil || len(names) != 1 || names[0].Name() != "Plan.md" {
		t.Fatalf("%v %v", names, err)
	}
}

func TestNamesThatDifferOnlyInTheirAccents(t *testing.T) {
	s := testStore(t, t.TempDir())
	s.ignoreCase = true
	first := create(t, s, "a", "caf\u00e9.md", "first")
	second := create(t, s, "b", "cafe\u0301.md", "second")
	if first.Path != "caf\u00e9.md" || !strings.HasPrefix(second.Path, "cafe\u0301-") {
		t.Fatalf("%q %q", first.Path, second.Path)
	}
}

func TestNamesThatDifferOnlyInCase(t *testing.T) {
	s := testStore(t, t.TempDir())
	s.ignoreCase = true
	first := create(t, s, "a", "work/plan.md", "first")
	second := create(t, s, "b", "Work/PLAN.md", "second")
	if first.Path != "work/plan.md" || !strings.HasPrefix(second.Path, "work/PLAN-") {
		t.Fatalf("%q %q", first.Path, second.Path)
	}
	strict := op("c", "create", "A", 10, 0)
	strict.Path, strict.Strict = "work/Plan.md", true
	if _, err := s.Apply(strict); !errors.Is(err, ErrRejected) {
		t.Fatalf("a strict change got another name: %v", err)
	}
	for id, want := range map[string]string{"a": "first", "b": "second"} {
		if doc, err := s.Read(id); err != nil || doc.Text != want {
			t.Fatalf("%s: %+v %v", id, doc, err)
		}
	}
}
