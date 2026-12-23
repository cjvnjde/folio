package vault

import (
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
