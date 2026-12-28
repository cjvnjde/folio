package vault

import (
	"encoding/json/v2"
	"errors"
	"io"
	"testing"
)

func TestHistoryPageExclusiveAcrossMove(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "first.md", "original")
	move := op("n", "move", "A", 8, 1)
	move.Path = "next.md"
	apply(t, s, move)
	edit := op("n", "edit", "A", 9, 2)
	edit.Text = "current"
	apply(t, s, edit)
	recent, err := s.History("n", 0, 2)
	if err != nil || len(recent) != 2 || recent[0].Text != "current" || recent[1].Path != "next.md" {
		t.Fatalf("%+v %v", recent, err)
	}
	earlier, err := s.History("n", recent[1].Revision, 2)
	if err != nil || len(earlier) != 1 || earlier[0].Path != "first.md" || earlier[0].Text != "original" {
		t.Fatalf("%+v %v", earlier, err)
	}
}

func TestHistoryBranchKeepsBothPaths(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "branch.md", "original")
	edit := op("n", "edit", "A", 8, 1)
	edit.Text = "first path"
	apply(t, s, edit)
	restore := op("n", "restore", "A", 9, 2)
	restore.RestoreRevision = 1
	apply(t, s, restore)
	next := op("n", "edit", "A", 10, 3)
	next.Text = "second path"
	apply(t, s, next)
	rows, err := s.History("n", 0, 0)
	if err != nil || len(rows) != 4 || rows[0].Text != "second path" || rows[0].BranchFrom != 0 || rows[1].BranchFrom != 1 || rows[1].Text != "original" || rows[2].Text != "first path" {
		t.Fatalf("unexpected history %+v %v", rows, err)
	}
}

func TestHistoryDistinguishesClearedAlternativeFromAbsentAlternative(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "doc", "A.md", "original")
	later := op("doc", "edit", "B", 11, 1)
	later.Text = "updated"
	apply(t, s, later)
	apply(t, s, op("doc", "edit", "A", 10, 1)) // a stale edit cleared the whole note
	rows, err := s.History("doc", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 || rows[0].Text != later.Text {
		t.Fatalf("expected a retained edit, got %+v", rows)
	}
	raw, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	var wire []struct {
		Alternative *string `json:"alternative"`
	}
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatal(err)
	}
	if wire[0].Alternative == nil || *wire[0].Alternative != "" || wire[1].Alternative != nil {
		t.Fatalf("incorrect history alternatives: %s", raw)
	}
}

func TestHistoryHoldsTheTextOfTextFiles(t *testing.T) {
	s := testStore(t, t.TempDir())
	attach(t, s, "file", "trails.csv", "\ufeffTrail,Done\nPico,no\n")
	apply(t, s, replace("B", 10, 1, "", "Trail,Done\nPico,yes\n"))
	// The laptop was offline, and its change in the same place loses.
	apply(t, s, replace("A", 9, 1, "", "Trail,Done\nPico,maybe\n"))
	apply(t, s, replace("B", 12, 3, "", "\xff\x00"))
	rows, err := s.History("file", 0, 0)
	if err != nil || len(rows) != 4 {
		t.Fatalf("%+v %v", rows, err)
	}
	if rows[0].Text != "" || rows[0].Size != 2 {
		t.Errorf("what is no text: %+v", rows[0])
	}
	if a := rows[1].Alternative; a == nil || *a != "Trail,Done\nPico,maybe\n" {
		t.Errorf("the version that lost: %v", a)
	}
	if rows[2].Text != "Trail,Done\nPico,yes\n" || rows[3].Text != "Trail,Done\nPico,no\n" {
		t.Errorf("%q, %q", rows[2].Text, rows[3].Text)
	}
}

func TestOldVersionsOfAttachments(t *testing.T) {
	s := testStore(t, t.TempDir())
	attach(t, s, "file", "a.png", "one")
	apply(t, s, replace("A", 10, 1, "", "second"))
	apply(t, s, op("file", "trash", "A", 11, 2))
	create(t, s, "note", "A.md", "text")
	for revision, want := range map[int64]string{1: "one", 2: "second", 3: "second"} {
		f, e, err := s.AssetVersion("file", revision)
		if err != nil {
			t.Fatal(revision, err)
		}
		got, err := io.ReadAll(f)
		f.Close()
		if err != nil || string(got) != want || e.Size != int64(len(want)) || e.Hash != hash([]byte(want)) {
			t.Errorf("version %d: %q, %+v, %v", revision, got, e, err)
		}
	}
	for id, revision := range map[string]int64{"file": 4, "note": 1, "missing": 1} {
		if _, _, err := s.AssetVersion(id, revision); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: %v", id, err)
		}
	}
	rows, err := s.History("file", 0, 0)
	if err != nil || rows[0].Text != "" || rows[1].Text != "" {
		t.Errorf("a picture has no text: %+v %v", rows, err)
	}
}

// An answer of the assistant can go on with what it restores before that is done.
func TestOnlyTheTrashIsReadAsTrashed(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "note", "Note.md", "text")
	if _, err := s.Trashed("note"); !errors.Is(err, ErrNotFound) {
		t.Error("read a note that is not in the trash", err)
	}
	apply(t, s, op("note", OpKindTrash, "A", 8, 1))
	if _, err := s.Read("note"); !errors.Is(err, ErrNotFound) {
		t.Error("read a note from the trash", err)
	}
	if doc, err := s.Trashed("note"); err != nil || doc.Text != "text" || doc.Path != "Note.md" || !doc.Deleted {
		t.Errorf("%+v %v", doc, err)
	}
	if _, err := s.Trashed("other"); !errors.Is(err, ErrNotFound) {
		t.Error(err)
	}
}
