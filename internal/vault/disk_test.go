package vault

import (
	"errors"
	"os"
	"path/filepath"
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
	if history, err := s.HistoryPage("n", 0, 0); err != nil || history[len(history)-1].Text != "text" {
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
