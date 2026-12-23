package vault

import (
	"errors"
	"os"
	"path/filepath"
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
