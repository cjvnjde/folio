package vault

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestEditOfANoteThatBecameALink(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "one")
	file := filepath.Join(dir, "vault/note.md")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("elsewhere.md", file); err != nil {
		t.Fatal(err)
	}
	edit := op("n", "edit", "A", 9, 1)
	edit.Text, edit.EditedAt = "two", time.Now().Add(time.Second)
	if saved := apply(t, s, edit); saved.Deleted || saved.Text != "two" || saved.Path == "note.md" {
		t.Fatalf("%+v", saved)
	}
	if target, err := os.Readlink(file); err != nil || target != "elsewhere.md" {
		t.Fatalf("replaced the link: %q %v", target, err)
	}
}

// A file of another user, or the lost+found folder of a new disk.
func TestUnreadableFilesDoNotStopTheVault(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	create(t, s, "known", "work/known.md", "text")
	deny := func(p string) {
		t.Helper()
		full := filepath.Join(dir, "vault", p)
		if err := os.Chmod(full, 0); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { os.Chmod(full, 0700) })
	}
	write(t, dir, "secret.md", "text")
	write(t, dir, "secret.pdf", "text")
	deny("secret.md")
	deny("secret.pdf")
	if _, err := os.ReadFile(filepath.Join(dir, "vault/secret.md")); err == nil {
		t.Skip("this user can read everything")
	}
	if err := os.Mkdir(filepath.Join(dir, "vault/lost+found"), 0); err != nil {
		t.Fatal(err)
	}
	create(t, s, "other", "other.md", "still saves")

	// Folio keeps what it knows about a file that it can't read any more.
	deny("work/known.md")
	create(t, s, "third", "third.md", "still saves")
	edit := op("known", "edit", "A", 9, 1)
	edit.Text = "more text"
	if _, err := s.Apply(edit); !errors.Is(err, ErrRejected) {
		t.Fatalf("other changes would wait for this one: %v", err)
	}
	deny("work")
	create(t, s, "fourth", "fourth.md", "still saves")
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	if got, want := livePaths(s), "work fourth.md other.md third.md work/known.md"; got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
	secret := op("secret", "create", "A", 10, 0)
	secret.Path = "secret.md"
	if _, err := s.Apply(secret); !errors.Is(err, ErrRejected) {
		t.Fatalf("took the name of a file that it can't read: %v", err)
	}
}

// Another program can save a note in two parts, and stop in the middle of a letter.
func TestNoteWithoutValidTextKeepsItsIdentity(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	create(t, s, "n", "note.md", "![](a.png)\n")
	upload(t, s, "a", "a.png")
	for name, content := range map[string]string{
		"half-a-letter": "Gr\xc3",
		"a-NUL":         "Gr\x00",
		"too-much-text": strings.Repeat("a", MaxNoteBytes+1),
	} {
		write(t, dir, "note.md", content)
		create(t, s, name, name+".md", "other notes still save")
		if e, _ := s.Lookup("n"); e.Deleted || e.Revision != 1 {
			t.Fatalf("%s: %+v", name, e)
		}
		edit := op("n", "edit", "A", 9, 1)
		edit.Text = "from the app"
		if _, err := s.Apply(edit); !errors.Is(err, ErrRejected) || !strings.Contains(err.Error(), "UTF-8") {
			t.Fatalf("%s: no clear answer: %v", name, err)
		}
		if data, err := os.ReadFile(filepath.Join(dir, "vault/note.md")); err != nil || string(data) != content {
			t.Fatalf("%s: changed the file: %v", name, err)
		}
	}
	// A file that it links to can still move.
	if err := os.Rename(filepath.Join(dir, "vault/a.png"), filepath.Join(dir, "vault/b.png")); err != nil {
		t.Fatal(err)
	}
	create(t, s, "last", "last.md", "still saves")
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s = testStore(t, dir)
	write(t, dir, "note.md", "Grün\n")
	create(t, s, "next", "next.md", "")
	if d, err := s.Read("n"); err != nil || d.Text != "Grün\n" {
		t.Fatalf("the note is not back: %+v %v", d, err)
	}
	if e, _ := s.Lookup("a"); e.Path != "b.png" {
		t.Fatalf("lost the file that moved: %+v", e)
	}
}

func TestRestoredVaultKeepsThreadsOfUnchangedNotes(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"same", "other"} {
		create(t, s, id, id+".md", "sample text")
		comment := op(id, "thread", "A", 8, 1)
		comment.Thread = &Thread{ID: "t", To: 6, Quote: "sample", Status: "open", Messages: []Message{{ID: "m", Author: "owner", Text: "Why?"}}}
		apply(t, s, comment)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	// A checkout of the Git repository has only the vault folder.
	fresh := t.TempDir()
	if err = os.Rename(filepath.Join(dir, "vault"), filepath.Join(fresh, "vault")); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(fresh, "vault/other.md"), []byte("sample text, edited"), 0600); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, fresh)
	for id, want := range map[string]ThreadStatus{"same": ThreadStatusOpen, "other": ThreadStatusDetached} {
		doc, err := s.Read(id)
		if err != nil || len(doc.Threads) != 1 || doc.Threads[0].Status != want {
			t.Errorf("%s: %+v %v", id, doc.Threads, err)
		}
	}
	var m manifest
	if err = s.readPortable(manifestFile, &m); err != nil {
		t.Fatal(err)
	}
	for _, e := range m.Entries {
		if kept := e.UpdatedAt.Year() == 2025; kept != (e.ID == "same") {
			t.Errorf("%s: updated %v", e.ID, e.UpdatedAt)
		}
		if kept := e.EditedAt.Year() == 2025; kept != (e.ID == "same") {
			t.Errorf("%s: edited %v", e.ID, e.EditedAt)
		}
	}
}

func TestPortableRestoreAndSymlinkBoundary(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	empty := op("folder", "create", "x", 8, 0)
	empty.Path, empty.FileKind = "empty", "folder"
	apply(t, s, empty)
	create(t, s, "n", "portable.md", "untouched\r\n")
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	// Mimic a Git-only checkout: move the working tree but neither SQLite,
	// recovery objects, nor empty directories.
	fresh := t.TempDir()
	if err = os.Rename(filepath.Join(dir, "vault"), filepath.Join(fresh, "vault")); err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(filepath.Join(fresh, "vault/empty")); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(".workspace", filepath.Join(fresh, "vault/alias")); err != nil {
		t.Fatal(err)
	}
	r := testStore(t, fresh)
	if d, err := r.Read("n"); err != nil || d.Text != "untouched\r\n" {
		t.Fatalf("portable restore changed note: %+v %v", d, err)
	}
	if d, err := r.Read("folder"); err != nil || d.Path != "empty" {
		t.Fatalf("empty directory lost: %+v %v", d, err)
	}
	bad := op("bad", "create", "y", 9, 0)
	bad.Path = "alias/injected.md"
	if _, err := r.Apply(bad); err == nil {
		t.Fatal("allowed a metadata alias")
	}
	if _, err = os.Stat(filepath.Join(fresh, "vault/.workspace/injected.md")); !os.IsNotExist(err) {
		t.Fatal("unexpected write to metadata")
	}
}

// Programs such as rsync and unzip set the time of a file after they write it.
func TestScanFindsAChangeWithTheSameSizeAndTime(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "one")
	upload(t, s, "a", "a.png")
	time.Sleep(60 * time.Millisecond) // until another change has another time
	scan := func() {
		t.Helper()
		s.mu.Lock()
		defer s.mu.Unlock()
		if err := s.reconcile(false); err != nil {
			t.Fatal(err)
		}
	}
	scan()
	for name, content := range map[string]string{"note.md": "two", "a.png": "b"} {
		file := filepath.Join(dir, "vault", name)
		before, err := os.Stat(file)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(file, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		if err = os.Chtimes(file, before.ModTime(), before.ModTime()); err != nil {
			t.Fatal(err)
		}
		if after, err := os.Stat(file); err != nil || after.Size() != before.Size() || !after.ModTime().Equal(before.ModTime()) || !os.SameFile(before, after) {
			t.Fatalf("not the case to test: %v", err)
		}
	}
	scan()
	if d, _ := s.Read("n"); d.Text != "two" {
		t.Errorf("the note still says %q", d.Text)
	}
	if e, _ := s.Lookup("a"); e.Hash != hash([]byte("b")) {
		t.Error("the attachment is still the old one")
	}
}

// Some network file systems don't report every change. The daily cleanup reads
// all files, and an edit always reads its own.
func TestUnreportedChangesAreFound(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "one")
	create(t, s, "m", "more.md", "one")
	hide := func(name, content string) {
		t.Helper()
		write(t, dir, name, content)
		st, err := os.Stat(filepath.Join(dir, "vault", name))
		if err != nil {
			t.Fatal(err)
		}
		s.observed[name] = diskFile{kind: KindNote, token: hash([]byte("one")), stat: st, settled: true}
	}
	s.mu.Lock()
	hide("note.md", "two")
	hide("more.md", "one\ntwo")
	if err := s.reconcile(false); err != nil {
		t.Fatal(err)
	}
	if text := s.items["n"].Text; text != "one" {
		t.Fatalf("not the case to test: %q", text)
	}
	s.mu.Unlock()
	edit := op("m", "edit", "A", 9, 1)
	edit.Text, edit.EditedAt = "zero\none", time.Now()
	if got := apply(t, s, edit).Text; got != "zero\none\ntwo" {
		t.Fatalf("an edit in the app wrote %q over the change", got)
	}
	if d, _ := s.Read("n"); d.Text != "one" {
		t.Fatalf("the edit read all files again")
	}
	sweepAt(t, s, time.Now())
	if d, _ := s.Read("n"); d.Text != "two" {
		t.Fatalf("the daily cleanup did not find the change: %q", d.Text)
	}
}

func TestIsSettled(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 10, 0, time.UTC)
	for age, want := range map[time.Duration]bool{
		time.Second: false, 2 * time.Second: false, 3 * time.Second: true, // a disk that only knows seconds
		10*time.Millisecond + 1: false, time.Second + 1: true,
		-time.Hour: false, // the clock of a server elsewhere
	} {
		if got := isSettled(now.Add(-age), now); got != want {
			t.Errorf("changed %v ago: %v", age, got)
		}
	}
}
