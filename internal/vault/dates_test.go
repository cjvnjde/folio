package vault

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestEditDates(t *testing.T) {
	s := testStore(t, t.TempDir())
	hour := func(id string) int {
		t.Helper()
		e, ok := s.Lookup(id)
		if !ok {
			t.Fatalf("%s is missing", id)
		}
		return e.EditedAt.Hour()
	}
	change := func(id string, kind OpKind, hour int, edit func(*Operation)) Receipt {
		t.Helper()
		e, _ := s.Lookup(id)
		o := op(id, kind, "A", hour, e.Revision)
		if edit != nil {
			edit(&o)
		}
		return apply(t, s, o)
	}
	first := create(t, s, "plan", "Plan.md", "plan")
	create(t, s, "trip", "Trip.md", "[[Plan]]")

	change("plan", "move", 8, func(o *Operation) { o.Path = "Next.md" })
	if doc, _ := s.Read("trip"); doc.Text != "[[Next]]" || hour("trip") != 7 || hour("plan") != 7 {
		t.Fatalf("a move counts as an edit: %q %d %d", doc.Text, hour("trip"), hour("plan"))
	}
	change("plan", "thread", 9, func(o *Operation) {
		o.Thread = &Thread{ID: "t", To: 4, Quote: "plan", Status: "open", Messages: []Message{{ID: "m", Author: "owner", Text: "Why?"}}}
	})
	if hour("plan") != 7 {
		t.Fatal("a comment counts as an edit")
	}
	change("trip", "edit", 11, func(o *Operation) { o.Text = "[[Next]]\nand more" })
	if hour("trip") != 11 {
		t.Fatalf("edited at %d", hour("trip"))
	}
	change("trip", "edit", 12, func(o *Operation) { o.Text = "[[Next]]\nand more" })
	if hour("trip") != 11 {
		t.Fatal("the same text counts as an edit")
	}

	// Written at 10 on a device that was offline until now.
	change("plan", "edit", 13, func(o *Operation) { o.Text = "plan\n\nlater" })
	late := op("plan", "edit", "B", 10, first.Revision)
	late.Text = "the plan"
	apply(t, s, late)
	if doc, _ := s.Read("plan"); doc.Text != "the plan\n\nlater" || hour("plan") != 13 {
		t.Fatalf("a late edit takes the date back: %q %d", doc.Text, hour("plan"))
	}

	if r := change("plan", "trash", 14, nil); r.DeletedAt.Hour() != 14 || r.EditedAt.Hour() != 13 {
		t.Fatalf("deleted %v, edited %v", r.DeletedAt, r.EditedAt)
	}
	if r := change("plan", "restore", 15, nil); !r.DeletedAt.IsZero() || r.EditedAt.Hour() != 13 {
		t.Fatalf("restored with %v, edited %v", r.DeletedAt, r.EditedAt)
	}
	if r := change("plan", "restore", 16, func(o *Operation) { o.RestoreRevision = 1 }); r.EditedAt.Hour() != 16 {
		t.Fatalf("an earlier version is no edit: %v", r.EditedAt)
	}
}

func TestDatesOfOlderHeadsAndFiles(t *testing.T) {
	dir := t.TempDir()
	written := time.Date(2024, 5, 1, 9, 0, 0, 0, time.UTC)
	file := filepath.Join(dir, "vault", "Old.md")
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(file, written, written); err != nil {
		t.Fatal(err)
	}
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if entries, _ := s.Tree(); len(entries) != 1 || !entries[0].EditedAt.Equal(written) {
		t.Fatalf("the date of the file is lost: %+v", entries)
	}
	create(t, s, "n", "Note.md", "note")
	create(t, s, "gone", "Gone.md", "gone")
	apply(t, s, op("gone", "trash", "A", 9, 1))
	// Folio didn't store these at first.
	if _, err = s.db.Exec(`UPDATE vault_revisions SET head=json_remove(CAST(head AS TEXT),'$.editedAt','$.deletedAt')`); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	if e, _ := s.Lookup("n"); e.EditedAt.Hour() != 7 {
		t.Fatalf("no date for an older note: %+v", e)
	}
	if e, _ := s.Lookup("gone"); e.EditedAt.Hour() != 7 || e.DeletedAt.Hour() != 9 {
		t.Fatalf("no date in the trash: %+v", e)
	}
}
