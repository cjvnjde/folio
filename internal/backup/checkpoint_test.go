package backup

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"folio/internal/vault"
)

// watchGit puts a script in front of Git, and returns what it was asked since.
func watchGit(t *testing.T, script string) (asked func() []string) {
	t.Helper()
	real, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	calls := filepath.Join(dir, "calls")
	text := fmt.Sprintf("#!/bin/sh\necho \"$*\" >> '%s'\n%s\nexec '%s' \"$@\"\n", calls, script, real)
	if err := os.WriteFile(filepath.Join(dir, "git"), []byte(text), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return func() []string {
		data, _ := os.ReadFile(calls)
		os.Remove(calls)
		return strings.Split(string(data), "\n")
	}
}

func asks(calls []string, command string) (n int) {
	for _, call := range calls {
		if strings.Contains(call, " "+command+" ") {
			n++
		}
	}
	return n
}

func TestCheckpointAfterARestartOnlyStoresWhatChanged(t *testing.T) {
	root := t.TempDir()
	for i := range 5 {
		write(t, filepath.Join(root, "vault"), fmt.Sprintf("notes/%d.md", i), fmt.Sprint("text ", i))
	}
	w := worker(t, root)
	syncNow(t, w, false)
	w, err := New(root, w.store, Config{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.unsubscribe()

	asked := watchGit(t, "")
	head := run(t, w.repo, "rev-parse", "HEAD")
	syncNow(t, w, false)
	if n := asks(asked(), "hash-object"); n != 0 || run(t, w.repo, "rev-parse", "HEAD") != head {
		t.Fatalf("stored %d files again", n)
	}

	ids := map[string]string{}
	entries, _ := w.store.Tree()
	for _, e := range entries {
		ids[e.Path] = e.ID
	}
	submit(t, w, vault.Operation{Kind: vault.OpKindMove, EntityID: ids["notes"], Path: "texts"})
	submit(t, w, vault.Operation{Kind: vault.OpKindEdit, EntityID: ids["notes/0.md"], Text: "changed"})
	syncNow(t, w, false)
	// The new text and the manifest.
	if n := asks(asked(), "hash-object"); n != 2 {
		t.Fatalf("stored %d files instead of 2", n)
	}
	for name, want := range map[string]string{"texts/0.md": "changed", "texts/4.md": "text 4"} {
		if got := run(t, w.repo, "show", "HEAD:"+name); got != want {
			t.Fatalf("%s is %q", name, got)
		}
	}
	run(t, w.repo, "fsck", "--strict")
}

func TestNoteThatFolioCannotReadStaysInTheRecord(t *testing.T) {
	root := t.TempDir()
	vaultDir := filepath.Join(root, "vault")
	write(t, vaultDir, "text.md", "text")
	write(t, vaultDir, "locked.md", "locked")
	w := worker(t, root)
	syncNow(t, w, false)

	write(t, vaultDir, "text.md", "caf\xe9")
	if err := os.Chmod(filepath.Join(vaultDir, "locked.md"), 0); err != nil {
		t.Fatal(err)
	}
	w, err := New(root, w.store, Config{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.unsubscribe()
	create(t, w, "new", "new.md", "new")
	syncNow(t, w, false)
	for name, want := range map[string]string{"text.md": "text", "locked.md": "locked", "new.md": "new"} {
		if got := run(t, w.repo, "show", "HEAD:"+name); got != want {
			t.Errorf("%s is %q", name, got)
		}
	}
}

// Folders of notes can have the names that programs use for their own files.
func TestOnlySecretsAndLeftoversStayOutOfTheRecord(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "vault")
	recorded := []string{
		"#Projects/#1.md", "Cache/a.md", "Chats/Anna.md", "Logs/Monday.md", "Logs/assets/photo.png", "Recovery/Knee.md",
		"Server.log/Setup.md", "Session.md", "Sessions/2026/Notes.MD", "Sessions/Secrets at home.md", "Sessions/Therapy.md", "State/Bavaria.md", "Temp/Ideas.md",
	}
	left := []string{
		"Logs/id_rsa", "Logs/server.key", "Logs/server.log", "Password.md", "Private/Diary.md", "Recovery/blobs/5e884898",
		"Secrets/Bank.md", "Secrets/Work/Door.md", "Sessions/sess_4f2a", "State/app.sqlite", "Temp/aws-credentials.csv", "Temp/draft.md~",
		"Temp/id_rsa.txt", "Temp/prod.env", "credentials.json", "node_modules/lib/README.md", "session.json", "token.txt",
	}
	for _, name := range slices.Concat(recorded, left) {
		write(t, dir, name, "text of "+name)
	}
	write(t, dir, ".gitignore", "Private/\n")
	w := worker(t, root)
	syncNow(t, w, false)

	var got []string
	for _, name := range strings.Split(run(t, w.repo, "ls-tree", "-r", "-z", "--name-only", "HEAD"), "\x00") {
		if name != "" && name != manifestName {
			got = append(got, name)
		}
	}
	if !slices.Equal(got, recorded) {
		t.Errorf("recorded %q, want %q", got, recorded)
	}
	// The owner sees the rest. A folder stands for all that is in it.
	want := []string{
		"Logs/id_rsa", "Logs/server.key", "Logs/server.log", "Password.md", "Private/", "Recovery/blobs/5e884898",
		"Secrets/", "Sessions/sess_4f2a", "State/app.sqlite", "Temp/aws-credentials.csv", "Temp/draft.md~",
		"Temp/id_rsa.txt", "Temp/prod.env", "credentials.json", "node_modules/", "session.json", "token.txt",
	}
	if got := w.Status().LeftOut; !slices.Equal(got, want) {
		t.Errorf("left out %q, want %q", got, want)
	}

	entries, _ := w.store.Tree()
	for _, e := range entries {
		if e.Path == "Password.md" {
			submit(t, w, vault.Operation{Kind: vault.OpKindMove, EntityID: e.ID, Path: "Wi-Fi.md"})
		}
	}
	syncNow(t, w, false)
	if slices.Contains(w.Status().LeftOut, "Password.md") || run(t, w.repo, "show", "HEAD:Wi-Fi.md") != "text of Password.md" {
		t.Error("a new name does not bring the note into the record")
	}
}
