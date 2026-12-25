package vault

import (
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func createFolder(t *testing.T, s *Store, id, p string) Receipt {
	t.Helper()
	o := op(id, "create", "A", 7, 0)
	o.FileKind, o.Path = KindFolder, p
	return apply(t, s, o)
}

func write(t *testing.T, dir, p, text string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, "vault", p), []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

// A folder that holds a file Folio doesn't track stays on disk. The attachment
// that should take its name in the same change can't be written there.
func TestFolderThatCannotBeRemovedDoesNotStopTheVault(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	createFolder(t, s, "folder", "data")
	write(t, dir, "data/.keep", "")
	attachment := op("file", "asset", "B", 8, 0)
	attachment.Path, attachment.Data = "data", []byte("bytes")
	apply(t, s, attachment)
	apply(t, s, op("folder", "trash", "A", 9, 1))
	create(t, s, "n", "note.md", "still saves")
	if _, err := os.Stat(filepath.Join(dir, "vault/data/.keep")); err != nil {
		t.Fatal("removed a file that Folio doesn't track")
	}
}

// A folder with a file that Folio doesn't track stays on disk when it goes to the
// trash or gets another name. It is no folder of the vault then, until it holds a
// file of the vault or a folder takes its place.
func TestFolderThatStaysOnDiskDoesNotComeBack(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	scan := func() {
		t.Helper()
		s.mu.Lock()
		err := s.reconcile(true)
		s.mu.Unlock()
		if err != nil {
			t.Fatal(err)
		}
	}
	// The paths of what is in the vault and not in the trash, by ID.
	live := func() map[string]string {
		s.mu.RLock()
		defer s.mu.RUnlock()
		paths := map[string]string{}
		for id, h := range s.items {
			if !h.Deleted {
				paths[id] = h.Path
			}
		}
		return paths
	}
	expect := func(when string, want map[string]string) {
		t.Helper()
		if got := live(); !maps.Equal(got, want) {
			t.Fatalf("%s the vault has %v, not %v", when, got, want)
		}
	}
	createFolder(t, s, "project", "Project")
	create(t, s, "a", "Project/a.md", "a")
	createFolder(t, s, "work", "Work")
	create(t, s, "b", "Work/b.md", "b")
	write(t, dir, "Project/.gitkeep", "")
	write(t, dir, "Work/.gitkeep", "")

	apply(t, s, op("project", "trash", "A", 8, 1))
	rename := op("work", "move", "A", 9, 1)
	rename.Path = "Done"
	apply(t, s, rename)
	after := map[string]string{"work": "Done", "b": "Done/b.md"}
	scan()
	expect("after the trash and the new name", after)
	for _, name := range []string{"Project/.gitkeep", "Work/.gitkeep"} {
		if _, err := os.Stat(filepath.Join(dir, "vault", name)); err != nil {
			t.Fatalf("removed %s, which Folio doesn't track", name)
		}
	}

	// It is not forgotten with the next start.
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	expect("after a start", after)

	// A file can't have its name. A folder takes its place, also the one from the trash.
	file := op("file", "asset", "B", 10, 0)
	file.Path, file.Data = "Work", []byte("bytes")
	if r := apply(t, s, file); r.Path == "Work" {
		t.Fatal("a file got the name of a folder that is on disk")
	}
	apply(t, s, op("file", "trash", "B", 11, 1))
	createFolder(t, s, "again", "Work")
	apply(t, s, op("project", "restore", "A", 12, 2))
	after = map[string]string{"work": "Done", "b": "Done/b.md", "again": "Work", "project": "Project", "a": "Project/a.md"}
	expect("with folders in their places", after)
	scan()
	expect("after the next scan", after)

	// With a file of the vault in it, it is a folder again.
	apply(t, s, op("again", "trash", "A", 13, 1))
	scan()
	delete(after, "again")
	expect("in the trash once more", after)
	write(t, dir, "Work/new.md", "new")
	scan()
	if paths := live(); len(paths) != len(after)+2 || !slices.Contains(slices.Collect(maps.Values(paths)), "Work/new.md") {
		t.Fatalf("a note in the folder did not bring it back: %v", paths)
	}
}

// A folder that someone made for later, with only a file that Folio doesn't track,
// is a folder of the vault.
func TestFolderWithOnlyUntrackedFilesIsAFolder(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	if err := os.Mkdir(filepath.Join(dir, "vault/Later"), 0700); err != nil {
		t.Fatal(err)
	}
	write(t, dir, "Later/.gitkeep", "")
	s.mu.Lock()
	err := s.reconcile(true)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, h := range s.items {
		found = found || h.Path == "Later" && h.Kind == KindFolder && !h.Deleted
	}
	if !found {
		t.Fatal("the folder is not in the vault")
	}
}

func TestReplaySkipsAFileWhoseFolderIsGone(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	createFolder(t, s, "folder", "work")
	folder := filepath.Join(dir, "vault/work")
	// The change is in the journal, but the disk refuses the file.
	if err := os.Chmod(folder, 0500); err != nil {
		t.Fatal(err)
	}
	note := op("n", "create", "A", 10, 0)
	note.Path, note.Text = "work/new.md", "text"
	if _, err := s.Apply(note); err == nil {
		t.Skip("this user can write anywhere")
	} else if errors.Is(err, ErrRejected) {
		t.Fatalf("a fault of the disk was blamed on the change: %v", err)
	}
	if err := s.Close(); err == nil {
		t.Fatal("the unfinished change was not reported")
	}
	if err := os.Chmod(folder, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(folder); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	create(t, s, "other", "other.md", "still saves")
	if history, err := s.History("n", 0, 0); err != nil || history[len(history)-1].Text != "text" {
		t.Fatalf("lost the text: %+v %v", history, err)
	}
}

func TestFolderWithOnlyLeftoversGoesToTrash(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "work/note.md", "text")
	write(t, dir, "work/.DS_Store", "Finder")
	write(t, dir, "work/.folio-0123", "an interrupted save")
	tree, _ := s.Tree()
	apply(t, s, op(tree[0].ID, "trash", "A", 9, tree[0].Revision))
	create(t, s, "other", "other.md", "")
	if got := livePaths(s); got != "other.md" {
		t.Fatalf("the folder came back: %s", got)
	}
}

func TestCrashAfterFolderWriteBeforeFinalize(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	create(t, s, "target", "old/target.md", "body")
	create(t, s, "ref", "index.md", "[[old/target|go]]")
	entries, _ := s.Tree()
	var folder Entry
	for _, e := range entries {
		if e.Path == "old" {
			folder = e
		}
	}
	o := op(folder.ID, "move", "A", 12, folder.Revision)
	o.Path = "new"
	// A failing finalize leaves the synced file batch and durable redo record
	// but no visible partial revision. The temporary trigger dies on close.
	s.DB().SetMaxOpenConns(1)
	if _, err = s.DB().Exec(`CREATE TEMP TRIGGER crash BEFORE INSERT ON vault_revisions BEGIN SELECT RAISE(ABORT,'power loss'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Apply(o); err == nil {
		t.Fatal("acknowledged uncommitted changes")
	}
	if d, err := s.Read("ref"); err != nil || d.Text != "[[old/target|go]]" {
		t.Fatalf("leaked batch: %+v %v", d, err)
	}
	if err = s.Close(); err == nil {
		t.Fatal("unfinished journal was not reported")
	}
	reopened := testStore(t, dir)
	if d, err := reopened.Read("ref"); err != nil || d.Text != "[[new/target|go]]" {
		t.Fatalf("missing rewrite: %+v %v", d, err)
	}
	before, c := reopened.Tree()
	r := apply(t, reopened, o)
	if r.Cursor != c || r.Path != "new" {
		t.Fatalf("non-idempotent replay: %+v (%v)", r, before)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "vault/new/target.md")); err != nil || string(b) != "body" {
		t.Fatalf("lost file: %q %v", b, err)
	}
}
