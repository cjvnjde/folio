package vault

import (
	"errors"
	"slices"
	"testing"
	"time"
)

// titles.test.ts has the same names.
func TestEmojiInTheNameOfANote(t *testing.T) {
	for name, want := range map[string][2]string{
		"🏖️ Porto":            {"🏖️", "Porto"},
		"👩🏽‍🌾  Two spaces":    {"👩🏽‍🌾", "Two spaces"},
		"1️⃣ First":           {"1️⃣", "First"},
		"🇺🇦 Kyiv":             {"🇺🇦", "Kyiv"},
		"🏴󠁧󠁢󠁳󠁣󠁴󠁿 Skye":        {"🏴󠁧󠁢󠁳󠁣󠁴󠁿", "Skye"},
		"Porto 🏖️":            {"", "Porto 🏖️"},
		"🏖️Porto":             {"", "🏖️Porto"},
		"🏖️":                  {"", "🏖️"},
		"1 First":             {"", "1 First"},
		"Übung":               {"", "Übung"},
		"🏖️ 🌊 Porto in June.": {"🏖️", "🌊 Porto in June."},
		"✔️ Done":             {"✔️", "Done"},
		"● Draft":             {"", "● Draft"},
		"✓ Done":              {"", "✓ Done"},
		"➜ Next":              {"", "➜ Next"},
		"→ Later":             {"", "→ Later"},
	} {
		if icon, title := SplitTitle(name); icon != want[0] || title != want[1] {
			t.Errorf("%q has the icon %q and the title %q", name, icon, title)
		}
	}
	for text, want := range map[string]bool{"🏖️": true, "❤": true, "👩🏽‍🌾": true, "●": false, "✓": false, "🏖️🌊": false, "a": false, "7": false, "": false, "🏖️ ": false, "🏖️/": false} {
		if IsEmoji(text) != want {
			t.Errorf("IsEmoji(%q) = %v", text, !want)
		}
	}
}

// shown are the paths of everything outside of the trash.
func shown(s *Store) []string {
	var paths []string
	tree, _ := s.Tree()
	for _, e := range tree {
		if !e.Deleted && e.Kind != KindFolder {
			paths = append(paths, e.Path)
		}
	}
	slices.Sort(paths)
	return paths
}

// Nothing mentions them, and no note may have them.
func TestTheOwnersIconsStay(t *testing.T) {
	s := testStore(t, t.TempDir())
	own := upload(t, s, "own", "assets/page-icons/own/A paper plane.png")
	former := upload(t, s, "former", "assets/page-icons/gone.png")
	sweepAt(t, s, time.Now().Add(2*day))
	if inTrash(t, s, own.ID) || !inTrash(t, s, former.ID) {
		t.Fatal("the cleanup took the wrong one")
	}
	apply(t, s, op(own.ID, "trash", "A", 8, own.Revision))
	sweepAt(t, s, time.Now().Add(40*day))
	if _, ok := s.Lookup(own.ID); ok {
		t.Fatal("a deleted icon is still there")
	}
}

func TestIconAndNameChangeTogether(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	rev := create(t, s, "page", "Trips/🏖️ Porto.md", "text").Revision
	create(t, s, "other", "Trips/🌊 Porto.md", "text")
	const picture = "assets/page-icons/page.png"
	change := func(path string, data string) (Receipt, error) {
		o := op("page", "move", "agent", 9, rev)
		// Its folder is all that it may change, and the icon belongs to the note.
		o.Strict, o.RestrictedFolder, o.Source = true, "Trips", SourceMCP
		o.Path, o.Icon = path, &Icon{Data: []byte(data)}
		o.RequestHash = "request"
		r, err := s.Apply(o)
		if err == nil {
			rev = r.Revision
			if again, err := s.Apply(o); err != nil || again.Revision != r.Revision || again.Cursor != r.Cursor {
				t.Error("done twice", again, err)
			}
		}
		return r, err
	}
	want := func(paths ...string) {
		t.Helper()
		if got := shown(s); !slices.Equal(got, paths) {
			t.Fatalf("got %q", got)
		}
	}

	r, err := change("Trips/Porto.md", "one")
	if err != nil || r.ID != "page" || r.Path != "Trips/Porto.md" {
		t.Fatal(r, err)
	}
	want("Trips/Porto.md", "Trips/🌊 Porto.md", picture)
	id := idAt(t, s, picture)
	if got := content(t, s, id); got != "one" {
		t.Fatal(got)
	}
	// Another picture is the next version of the file.
	if _, err := change("Trips/Porto.md", "two"); err != nil || idAt(t, s, picture) != id || content(t, s, id) != "two" {
		t.Fatal(err)
	}
	// Both change, or none of them.
	if _, err := change("Trips/🌊 Porto.md", ""); !errors.Is(err, ErrRejected) {
		t.Fatal(err)
	}
	want("Trips/Porto.md", "Trips/🌊 Porto.md", picture)
	if _, err := change("Trips/🏖️ Porto.md", ""); err != nil {
		t.Fatal(err)
	}
	want("Trips/🌊 Porto.md", "Trips/🏖️ Porto.md")
	if !inTrash(t, s, id) {
		t.Fatal("the picture is not in the trash")
	}
	// Without a picture there is none to remove, and a new one is a new file.
	if _, err := change("Trips/Porto.md", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := change("Trips/Porto.md", "three"); err != nil || idAt(t, s, picture) == id {
		t.Fatal(err)
	}
	if err := s.reconcile(true); err != nil {
		t.Fatal(err)
	}
	want("Trips/Porto.md", "Trips/🌊 Porto.md", picture)
}

func TestAGrantEndsAtOtherPictures(t *testing.T) {
	s := testStore(t, t.TempDir())
	rev := create(t, s, "page", "Trips/Porto.md", "text").Revision
	create(t, s, "outside", "Plan.md", "[[Trips/Porto]]")
	o := op("page", "move", "agent", 9, rev)
	o.Strict, o.RestrictedFolder, o.Source = true, "Trips", SourceMCP
	o.Path, o.Icon = "Trips/🏖️ Porto.md", &Icon{Data: []byte("picture")}
	// The link in the other note would have to change too.
	if _, err := s.Apply(o); !errors.Is(err, ErrRejected) {
		t.Fatal(err)
	}
	if got := shown(s); !slices.Equal(got, []string{"Plan.md", "Trips/Porto.md"}) {
		t.Fatalf("got %q", got)
	}
	folder := createFolder(t, s, "folder", "Work")
	o = op("folder", "move", "A", 9, folder.Revision)
	o.Path, o.Icon = "Work", &Icon{Data: []byte("picture")}
	if _, err := s.Apply(o); !errors.Is(err, ErrRejected) {
		t.Fatal("a folder has an icon")
	}
}

func idAt(t *testing.T, s *Store, p string) string {
	t.Helper()
	tree, _ := s.Tree()
	for _, e := range tree {
		if !e.Deleted && e.Path == p {
			return e.ID
		}
	}
	t.Fatal("nothing at " + p)
	return ""
}
