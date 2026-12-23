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
