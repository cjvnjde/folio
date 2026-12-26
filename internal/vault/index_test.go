package vault

import (
	"strings"
	"testing"
)

func TestTagsFollowEditsAndIncludeNestedOnes(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "a", "a.md", "Pack #Trip")
	create(t, s, "b", "b.md", "🌱 #trip/hiking and #trip")
	create(t, s, "c", "c.md", "---\ntags: [trip, food]\n---\nSoup")
	all := s.Tags()
	if len(all) != 3 || all[0].Name != "food" || all[1].Name != "trip" || all[2].Name != "trip/hiking" ||
		strings.Join(all[1].Notes, "") != "abc" {
		t.Fatalf("%+v", all)
	}
	hits := s.Tagged("TRIP")
	if len(hits) != 3 || hits[0].From != 5 || hits[1].From != 3 || hits[2].Excerpt != "Soup" {
		t.Fatalf("%+v", hits)
	}
	if hits := s.Tagged("trip/hiking"); len(hits) != 1 || hits[0].ID != "b" {
		t.Fatalf("%+v", hits)
	}
	edit := op("b", "edit", "A", 8, 1)
	edit.Text = "Nothing left"
	apply(t, s, edit)
	apply(t, s, op("c", "trash", "A", 9, 1))
	if all := s.Tags(); len(all) != 1 || all[0].Name != "Trip" || len(all[0].Notes) != 1 {
		t.Fatalf("%+v", all)
	}
}

func TestATagInEitherFormIsOne(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "a", "a.md", "#U\u0308bung/Montag")
	create(t, s, "b", "b.md", "Die #\u00dcbung")
	create(t, s, "c", "c.md", "---\ntags: [\u00fcbung]\n---\nText")
	create(t, s, "d", "d.md", "#\u00dcbung und #U\u0308bung")
	notes := map[string]string{}
	for _, tag := range s.Tags() {
		notes[tag.Name] = strings.Join(tag.Notes, "")
	}
	if len(notes) != 2 || notes["\u00dcbung"] != "bcd" || notes["U\u0308bung/Montag"] != "a" {
		t.Errorf("%q", notes)
	}
	for _, name := range []string{"\u00dcbung", "u\u0308bung"} {
		if hits := s.Tagged(name); len(hits) != 4 || hits[1].From != 4 {
			t.Errorf("%q: %+v", name, hits)
		}
	}
}

func TestIntroducingARootNotePreservesShortLinkIdentity(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "origin", "P/Weekly.md", "original")
	create(t, s, "doc", "P/Index.md", "[[Weekly]] and ![[Weekly#Plan]]")
	create(t, s, "other", "Scratch.md", "new")
	mv := op("other", "move", "A", 10, 1)
	mv.Path = "Weekly.md"
	apply(t, s, mv)
	if links := s.Links("origin"); len(links.Inbound) != 2 {
		t.Fatalf("lost destinations %+v", links)
	}
}

// The names look the same, but a file from a Mac can have a "U" with a separate mark.
func TestLinksInAnotherFormFollowTheirFile(t *testing.T) {
	const one, two = "\u00dcbung", "U\u0308bung"
	s := testStore(t, t.TempDir())
	upload(t, s, "picture", "P/"+two+".png")
	create(t, s, "origin", "P/"+two+".md", "original")
	const text = "[[" + one + "]] ![](" + one + ".png)"
	create(t, s, "doc", "P/Index.md", text)
	expect := func(step, want string) {
		t.Helper()
		if doc, err := s.Read("doc"); err != nil || doc.Text != want {
			t.Fatalf("%s: got %+q (%v), want %+q", step, doc.Text, err, want)
		}
		if note, picture := s.Links("origin").Inbound, s.Links("picture").Inbound; len(note) != 1 || len(picture) != 1 {
			t.Fatalf("%s: got backlinks %+v and %+v", step, note, picture)
		}
	}
	expect("nothing moved", text)

	move := func(id, path string) {
		t.Helper()
		e, _ := s.Lookup(id)
		o := op(id, "move", "A", 10, e.Revision)
		o.Path = path
		apply(t, s, o)
	}
	move("picture", "Bilder/"+two+".png")
	expect("the picture moved", "[["+one+"]] ![](../Bilder/"+one+".png)")

	// A new note has the name exactly as the link writes it.
	create(t, s, "other", "Scratch.md", "new")
	move("other", one+".md")
	expect("another note got the name", "[["+two+"]] ![](../Bilder/"+one+".png)")
}
