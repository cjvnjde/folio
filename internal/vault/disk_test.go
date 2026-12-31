package vault

import (
	"errors"
	"maps"
	"os"
	osexec "os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func createFolder(t *testing.T, s *Store, id, p string) Receipt {
	t.Helper()
	o := op(id, "create", "A", 7, 0)
	o.FileKind, o.Path = KindFolder, p
	return apply(t, s, o)
}

// failFinalize lets the next change get as far as the files. That leaves the synced
// file batch and the durable redo record, but no visible partial revision. The
// temporary trigger dies on close.
func failFinalize(t *testing.T, s *Store) {
	t.Helper()
	s.DB().SetMaxOpenConns(1)
	if _, err := s.DB().Exec(`CREATE TEMP TRIGGER crash BEFORE INSERT ON vault_revisions BEGIN SELECT RAISE(ABORT,'power loss'); END`); err != nil {
		t.Fatal(err)
	}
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

// A file that waits for the name of a folder gets it when the folder goes away, but
// not while the folder stays on disk. The next scan would miss the file there.
func TestFileDoesNotTakeThePathOfAFolderThatStays(t *testing.T) {
	for _, kind := range []OpKind{OpKindTrash, OpKindMove} {
		dir := t.TempDir()
		s := testStore(t, dir)
		folder := createFolder(t, s, "folder", "data")
		create(t, s, "note", "data/Note.md", "tracked")
		write(t, dir, "data/.keep", "")
		attachment := op("file", "asset", "B", 8, 0)
		attachment.Path, attachment.Data = "data", []byte("bytes")
		apply(t, s, attachment)

		change := op("folder", kind, "A", 9, folder.Revision)
		if kind == OpKindMove {
			change.Path = "other"
		}
		apply(t, s, change)
		scan := func() {
			t.Helper()
			s.mu.Lock()
			defer s.mu.Unlock()
			if err := s.reconcile(true); err != nil {
				t.Fatal(err)
			}
		}
		scan()
		if e, ok := s.Lookup("file"); !ok || e.Deleted || e.Path == "data" {
			t.Errorf("%s: the file is lost: %+v", kind, e)
		}

		if err := os.RemoveAll(filepath.Join(dir, "vault/data")); err != nil {
			t.Fatal(err)
		}
		scan()
		create(t, s, "later", "Later.md", "")
		if e, _ := s.Lookup("file"); e.Path != "data" {
			t.Errorf("%s: the file has the path %q once the folder is gone", kind, e.Path)
		}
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
	// The change is in the journal, but not finished.
	failFinalize(t, s)
	note := op("n", "create", "A", 10, 0)
	note.Path, note.Text = "work/new.md", "text"
	if _, err := s.Apply(note); err == nil || errors.Is(err, ErrRejected) {
		t.Fatalf("a fault of the server was blamed on the change: %v", err)
	}
	if err := s.Close(); err == nil {
		t.Fatal("the unfinished change was not reported")
	}
	if err := os.RemoveAll(filepath.Join(dir, "vault/work")); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	create(t, s, "other", "other.md", "still saves")
	if history, err := s.History("n", 0, 0); err != nil || history[len(history)-1].Text != "text" {
		t.Fatalf("lost the text: %+v %v", history, err)
	}
}

// A folder that another user copied into the vault, which Folio can only read. No
// change of it may get into the journal, where it would hold up all others, and the
// next start.
func TestFolderThatFolioCanOnlyRead(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	create(t, s, "n", "shared/note.md", "![](../a.png)")
	upload(t, s, "a", "a.png")
	upload(t, s, "unused", "shared/unused.png")
	upload(t, s, "other", "other.png")
	folder := filepath.Join(dir, "vault/shared")
	if err := os.Chmod(folder, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(folder, 0700) })
	if err := os.WriteFile(filepath.Join(folder, "try"), nil, 0600); err == nil {
		t.Skip("this user can write anywhere")
	}
	parent := ""
	for _, e := range s.items {
		if e.Path == "shared" {
			parent = e.ID
		}
	}
	edit := op("n", "edit", "A", 9, 1)
	edit.Text = "new text"
	add := op("new", "create", "A", 9, 0)
	add.Path = "shared/new.md"
	move := op("a", "move", "A", 9, 1) // the note would need another link
	move.Path = "b.png"
	for _, o := range []Operation{edit, add, move, op("n", "trash", "A", 9, 1), op(parent, "trash", "A", 9, 1)} {
		if _, err := s.Apply(o); !errors.Is(err, ErrRejected) || !strings.Contains(err.Error(), "no permission") {
			t.Errorf("%s of %s: no clear answer: %v", o.Kind, o.EntityID, err)
		}
	}
	create(t, s, "still", "still.md", "saves")

	// The picture moves in the folder. The link can't follow, and the scan goes on.
	if err := os.Rename(filepath.Join(dir, "vault/a.png"), filepath.Join(dir, "vault/b.png")); err != nil {
		t.Fatal(err)
	}
	create(t, s, "too", "too.md", "saves")
	if e, _ := s.Lookup("a"); e.Path != "b.png" || e.Deleted {
		t.Fatalf("lost the file that moved: %+v", e)
	}
	sweepAt(t, s, time.Now().Add(day))
	if e, _ := s.Lookup("unused"); e.Deleted || !inTrash(t, s, "other") {
		t.Fatal("the cleanup took what it can't remove, or left what it can")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	if d, err := s.Read("n"); err != nil || d.Text != "![](../a.png)" || d.Revision != 1 {
		t.Fatalf("changed a note that it can't write: %+v %v", d, err)
	}
}

// Finder can lock a single file, and a folder can hold a file that only its owner may
// remove.
func TestFilesThatFolioCannotRemove(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	createFolder(t, s, "folder", "work")
	write(t, dir, "work/.DS_Store", "Finder")
	folder := filepath.Join(dir, "vault/work")
	if err := os.Chmod(folder, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(folder, 0700) })
	apply(t, s, op("folder", "trash", "A", 9, 1))
	create(t, s, "n", "note.md", "text")
	if got := livePaths(s); got != "note.md" {
		t.Fatalf("the folder came back: %s", got)
	}
	file := filepath.Join(dir, "vault/note.md")
	if err := osexec.Command("chflags", "uchg", file).Run(); err != nil {
		t.Skip("this system has no locked files")
	}
	t.Cleanup(func() { osexec.Command("chflags", "nouchg", file).Run() })
	edit := op("n", "edit", "A", 9, 1)
	edit.Text = "new text"
	if _, err := s.Apply(edit); !errors.Is(err, ErrRejected) {
		t.Fatalf("no clear answer: %v", err)
	}
	create(t, s, "other", "other.md", "still saves")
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
	failFinalize(t, s)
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

// Two writers can save the same text at once, such as a request and the scan of the vault.
func TestTheSameBytesCanBeSavedTwiceAtOnce(t *testing.T) {
	s := testStore(t, t.TempDir())
	text := "written twice"
	digest := hash([]byte(text))
	left := strings.NewReader(text)
	other := false
	slow := readerFunc(func(buf []byte) (int, error) {
		if !other {
			other = true
			if _, err := s.saveText(text); err != nil {
				t.Fatal(err)
			}
		}
		return left.Read(buf)
	})
	if err := s.saveBlob(digest, slow); err != nil {
		t.Fatalf("the second writer failed: %v", err)
	}
	if got, err := s.blobs.ReadFile(digest); err != nil || string(got) != text {
		t.Fatalf("stored %q, %v", got, err)
	}
}
