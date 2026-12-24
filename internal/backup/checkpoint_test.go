package backup

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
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
