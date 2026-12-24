package vault

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// states lists which revisions have the state of their merges.
func states(t *testing.T, s *Store) (out []int64) {
	t.Helper()
	rows, err := s.db.Query(`SELECT revision FROM vault_revisions WHERE json_type(CAST(head AS TEXT),'$.State') IS NOT NULL ORDER BY revision`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var revision int64
		if err := rows.Scan(&revision); err != nil {
			t.Fatal(err)
		}
		out = append(out, revision)
	}
	return out
}

func exec(t *testing.T, s *Store, query string, args ...any) {
	t.Helper()
	if _, err := s.db.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

func TestUpgradeKeepsOnlyTheLastMergeState(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	create(t, s, "n", "n.md", "first line\nsecond line\nthird line\n")
	for i, text := range []string{"FIRST line\nsecond line\nthird line\n", "FIRST line\nsecond line\nTHIRD line\n"} {
		edit := op("n", "edit", "A", 8+i, int64(i+1))
		edit.Text = text
		apply(t, s, edit)
	}
	if got := states(t, s); len(got) != 1 || got[0] != 3 {
		t.Fatalf("revisions with a state: %v", got)
	}
	before, err := s.History("n", 0, 0)
	if err != nil {
		t.Fatal(err)
	}

	// What the first version left behind, with a change that was interrupted.
	exec(t, s, `DELETE FROM vault_schema WHERE version>1`)
	exec(t, s, `UPDATE vault_revisions SET head=CAST(json_set(CAST(head AS TEXT),'$.State',json_object('base',?)) AS BLOB) WHERE revision<3`, strings.Repeat("0", 3<<19))
	s.db.SetMaxOpenConns(1)
	exec(t, s, `CREATE TEMP TRIGGER crash BEFORE INSERT ON vault_revisions BEGIN SELECT RAISE(ABORT,'power loss'); END`)
	edit := op("n", "edit", "A", 11, 3)
	edit.Text = "FIRST line\nsecond line\nTHIRD line\nfourth line\n"
	if _, err := s.Apply(edit); err == nil {
		t.Fatal("acknowledged a change that is not stored")
	}
	if err := s.Close(); err == nil {
		t.Fatal("expected a change in the journal")
	}

	s = testStore(t, dir)
	if got := states(t, s); len(got) != 1 || got[0] != 4 {
		t.Fatalf("revisions with a state after the upgrade: %v", got)
	}
	after, err := s.History("n", 0, 0)
	if err != nil || len(after) != 4 || after[0].Text != edit.Text {
		t.Fatalf("lost the interrupted change: %+v %v", after, err)
	}
	for i, r := range after[1:] {
		if r != before[i] {
			t.Errorf("changed the history: %+v, was %+v", r, before[i])
		}
	}
	// The state still tells who wrote what: an older edit of the first line loses
	// against the one of 8 o'clock, and its edit of the second line wins.
	late := op("n", "edit", "B", 7, 1)
	late.EditedAt = late.EditedAt.Add(1)
	late.Text = "1st line\nSECOND line\nthird line\n"
	if got := apply(t, s, late).Text; got != "FIRST line\nSECOND line\nTHIRD line\nfourth line\n" {
		t.Fatalf("merged to %q", got)
	}
	exec(t, s, `PRAGMA wal_checkpoint(TRUNCATE)`)
	if st, err := os.Stat(filepath.Join(dir, "state/app.sqlite")); err != nil || st.Size() > 1<<20 {
		t.Fatalf("the upgrade did not free its space: %d bytes, %v", st.Size(), err)
	}
}

func TestNewerDataIsLeftAlone(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	create(t, s, "n", "n.md", "text")
	exec(t, s, `INSERT INTO vault_schema VALUES(?)`, schemaVersion+1)
	exec(t, s, `DROP TABLE vault_gc`)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if s, err = Open(dir); err == nil {
		s.Close()
		t.Fatal("opened the data of a newer version")
	}
	if !strings.Contains(err.Error(), "update Folio") {
		t.Fatalf("not a helpful answer: %v", err)
	}
	// The error came before anything changed.
	db := &Store{}
	if err := db.openDatabase(filepath.Join(dir, "state/app.sqlite")); err == nil {
		t.Fatal("opened it at the second attempt")
	}
	defer db.db.Close()
	var tables int
	if err := db.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name='vault_gc'`).Scan(&tables); err != nil || tables != 0 {
		t.Fatalf("changed the tables of a newer version: %d %v", tables, err)
	}
}
