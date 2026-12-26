package vault

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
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

// A folder with files that Folio doesn't track stays on disk, so a new spelling has to
// get to the folder that is there.
func TestCaseOfAFolderThatStaysOnDisk(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	if !s.ignoreCase {
		t.Skip("this disk tells names in another case apart")
	}
	create(t, s, "n", "work/plan.md", "text")
	write(t, dir, "work/.gitkeep", "")
	folder := s.items["n"].Parent
	// One that is in the trash already, and must not come back.
	createFolder(t, s, "inner", "work/inner")
	write(t, dir, "work/inner/.gitkeep", "")
	apply(t, s, op("inner", "trash", "A", 9, 1))
	expect := func(path string) {
		t.Helper()
		create(t, s, newID(), "Later.md", "") // looks at the disk first
		if e, _ := s.Lookup(folder); e.Path != path || e.Deleted {
			t.Fatalf("the folder should be at %s: %+v", path, e)
		}
		names, err := os.ReadDir(filepath.Join(dir, "vault"))
		if err != nil || !slices.ContainsFunc(names, func(f os.DirEntry) bool { return f.Name() == path }) {
			t.Fatalf("no folder %s on disk: %v %v", path, names, err)
		}
	}
	rename := op(folder, "move", "A", 10, 1)
	rename.Path = "Work"
	apply(t, s, rename)
	expect("Work")
	if got := livePaths(s); !strings.HasSuffix(got, " Work/plan.md") || strings.Contains(got, "inner") {
		t.Fatalf("lost the note, or found a folder of the trash: %s", got)
	}

	// The folder goes to the trash, and another one takes its place on disk.
	apply(t, s, op(folder, "trash", "A", 11, 2))
	folder = "again"
	createFolder(t, s, folder, "WORK")
	expect("WORK")
	createFolder(t, s, "inner-again", "WORK/inner")
	expect("WORK")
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

// A disk that ignores case goes by the case folding of Unicode, which knows more
// than lower case: the two forms of the Greek s, ß for ss, letters without a lower one.
func TestNamesThatDifferOnlyInFoldedCase(t *testing.T) {
	s := testStore(t, t.TempDir())
	s.ignoreCase = true
	for _, names := range [][2]string{
		{"οδος.md", "ΟΔΟΣ.md"}, {"5µm.md", "5μm.md"}, {"ſtop.md", "stop.md"}, {"Straße.md", "STRASSE.md"},
		{"\u13a3\u13cf\u13ef.md", "\uab73\uab9f\uabbf.md"}, {"ǅ.md", "ǆ.md"}, {"Plan.md", "PLAN.md"}, {"caf\u00e9.md", "CAFE\u0301.md"},
	} {
		if s.key(names[0]) != s.key(names[1]) {
			t.Errorf("%q and %q are one file on such a disk", names[0], names[1])
		}
	}
	for _, names := range [][2]string{{"İ.md", "i.md"}, {"ı.md", "i.md"}, {"ａ.md", "a.md"}, {"plan.md", "plan.MD.md"}} {
		if s.key(names[0]) == s.key(names[1]) {
			t.Errorf("%q and %q are two files on such a disk", names[0], names[1])
		}
	}
	first := create(t, s, "a", "οδος.md", "first")
	second := create(t, s, "b", "ΟΔΟΣ.md", "second")
	if first.Path != "οδος.md" || !strings.HasPrefix(second.Path, "ΟΔΟΣ-") {
		t.Fatalf("%q %q", first.Path, second.Path)
	}
	for id, want := range map[string]string{"a": "first", "b": "second"} {
		if doc, err := s.Read(id); err != nil || doc.Text != want {
			t.Fatalf("%s: %+v %v", id, doc, err)
		}
	}
}
