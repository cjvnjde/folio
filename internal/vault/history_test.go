package vault

import (
	"encoding/json/v2"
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
