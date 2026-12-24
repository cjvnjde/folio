package backup

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

func TestPackingKeepsEveryObject(t *testing.T) {
	w := worker(t, t.TempDir())
	submit(t, w, vault.Operation{Kind: vault.OpKindCreate, EntityID: "n", FileKind: vault.KindNote, Path: "note.md", Text: "text"})
	syncNow(t, w, false)
	w.tidy()
	if loose, packs, err := w.repo.count(t.Context()); err != nil || loose == 0 || packs != 0 {
		t.Fatalf("packed a small repository: %d loose, %d packs, %v", loose, packs, err)
	}

	// No commit mentions these. They can be what the owner staged once.
	var names strings.Builder
	dir := t.TempDir()
	for i := range looseLimit {
		name := filepath.Join(dir, fmt.Sprint(i))
		if err := os.WriteFile(name, fmt.Append(nil, "loose ", i), 0600); err != nil {
			t.Fatal(err)
		}
		fmt.Fprintln(&names, name)
	}
	out, err := w.repo.run(t.Context(), strings.NewReader(names.String()), "hash-object", "-w", "--stdin-paths")
	if err != nil {
		t.Fatal(err)
	}
	w.tidy()
	if loose, packs, err := w.repo.count(t.Context()); err != nil || loose != 0 || packs != 1 {
		t.Fatalf("%d loose, %d packs, %v", loose, packs, err)
	}
	for _, oid := range []string{out[:40], out[len(out)-40:]} {
		run(t, w.repo, "cat-file", "-e", oid)
	}
	run(t, w.repo, "fsck", "--strict")
	submit(t, w, vault.Operation{Kind: vault.OpKindEdit, EntityID: "n", Text: "next"})
	syncNow(t, w, false)
	if got := run(t, w.repo, "show", "HEAD:note.md") + run(t, w.repo, "show", "HEAD^:note.md"); got != "nexttext" {
		t.Fatalf("the history is %q", got)
	}
}

func TestShutdownAndEditsDoNotWaitForPacking(t *testing.T) {
	asked := watchGit(t, `case "$*" in *count-objects*) echo "count: 5000"; exit;; *" repack "*) sleep 60;; esac`)
	w := worker(t, t.TempDir())
	go w.Run(t.Context())
	var calls []string
	for start := time.Now(); asks(calls, "repack") == 0; time.Sleep(10 * time.Millisecond) {
		calls = append(calls, asked()...)
		if time.Since(start) > 10*time.Second {
			t.Fatal("did not pack")
		}
	}
	text := "written meanwhile"
	submit(t, w, vault.Operation{Kind: vault.OpKindCreate, EntityID: "n", FileKind: vault.KindNote, Path: "n.md", Text: text})
	start := time.Now()
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if took := time.Since(start); took > 7*time.Second {
		t.Fatalf("shutdown took %v", took)
	}
	if got := run(t, w.repo, "show", "HEAD:n.md"); got != text {
		t.Fatalf("the last checkpoint has %q", got)
	}
}
