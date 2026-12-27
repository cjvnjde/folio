package vault

import (
	"os"
	"path/filepath"
	"testing"
)

// The table is made by internal/server, whose tests have the rest.
func TestSizesFollowARenameAcrossARestart(t *testing.T) {
	dir := t.TempDir()
	open := func() *Store {
		t.Helper()
		s, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	exec := func(s *Store, query string) {
		t.Helper()
		if _, err := s.db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	expect := func(s *Store, step, want string) {
		t.Helper()
		var got string
		if err := s.db.QueryRow(`SELECT place FROM folio_sizes`).Scan(&got); err != nil || got != want {
			t.Fatalf("%s: got %s (%v), want %s", step, got, err, want)
		}
	}
	s := open()
	upload(t, s, "photo", "a.png")
	create(t, s, "trip", "Trip.md", "![[a.png]]")
	exec(s, `CREATE TABLE folio_sizes(cursor INTEGER PRIMARY KEY AUTOINCREMENT, entry TEXT NOT NULL, id TEXT NOT NULL,
		place TEXT, size TEXT, UNIQUE(entry,id) ON CONFLICT REPLACE)`)
	exec(s, `INSERT INTO folio_sizes VALUES(1,'trip','one','{"kind":"embed","from":0,"to":10,"file":"a.png","nth":0}','{"width":300,"height":0}')`)

	// The server stops before it has recorded the change that is in the journal.
	exec(s, `CREATE TRIGGER stop BEFORE DELETE ON vault_journal BEGIN SELECT RAISE(ABORT,'stop'); END`)
	move := op("photo", OpKindMove, "A", 8, 1)
	move.Path = "photo.png"
	if _, err := s.Apply(move); err == nil {
		t.Fatal("the change was recorded")
	}
	expect(s, "before the end of the change", `{"kind":"embed","from":0,"to":10,"file":"a.png","nth":0}`)
	exec(s, `DROP TRIGGER stop`)
	s.pending = nil // or closing the vault would finish it
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = open()
	expect(s, "after the restart", `{"kind":"embed","from":0,"to":14,"file":"photo.png","nth":0}`)

	// Another name while the server is off.
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(dir, "vault/photo.png"), filepath.Join(dir, "vault/b.png")); err != nil {
		t.Fatal(err)
	}
	s = open()
	expect(s, "a rename while it was off", `{"kind":"embed","from":0,"to":10,"file":"b.png","nth":0}`)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
}
