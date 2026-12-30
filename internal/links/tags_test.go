package links

import (
	"slices"
	"strings"
	"testing"
)

func TestTagPositions(t *testing.T) {
	const text = "---\r\ntags: [trip]\r\n---\r\n\r\n  Zoë 🌱 went\r\nand #back"
	tags := Read(text).Tags
	if len(tags) != 2 || tags[0].Excerpt != "Zoë 🌱 went" || tags[1].Excerpt != "and #back" {
		t.Fatalf("%+v", tags)
	}
	if want := strings.Index(text, "  Zoë"); tags[0].From != want {
		t.Errorf("property tag at %d, want %d", tags[0].From, want)
	}
	// "ë" is two bytes and one unit; the plant is four bytes and two units.
	if want := strings.Index(text, "#back") - 3; tags[1].From != want {
		t.Errorf("tag at %d, want %d", tags[1].From, want)
	}
}

func TestTagExcerptStartsAtAWord(t *testing.T) {
	line := strings.Repeat("walking ", 20)
	tags := Read("Before\r\n" + line + "#trip " + line + "\r\nAfter").Tags
	if got := tags[0].Excerpt; !strings.HasPrefix(got, "…walking walking") || !strings.Contains(got, "walking #trip walking") || strings.Contains(got, "After") {
		t.Fatal(got)
	}
	// Without an ASCII space in the preceding 100 runes, keep the tail instead of emptying it.
	noSpace := strings.Repeat("x", 120)
	got := Read(noSpace + "\t#trip").Tags[0].Excerpt
	if !strings.HasPrefix(got, "…"+strings.Repeat("x", 99)) {
		t.Fatalf("expected tail preserved when no space precedes tag, got %q", got)
	}
}

func TestHasTag(t *testing.T) {
	var found []string
	for _, name := range []string{"trip", "Trip/hiking", "tripod", "family/trip"} {
		if HasTag(name, "TRIP") {
			found = append(found, name)
		}
	}
	if !slices.Equal(found, []string{"trip", "Trip/hiking"}) {
		t.Fatal(found)
	}
	for _, names := range [][2]string{
		{"U\u0308bung/A", "\u00fcbung"},
		{"\u00fcbung", "U\u0308bung"},
		// The capital letter has no form in one.
		{"\u01f0", "J\u030c"},
	} {
		if !HasTag(names[0], names[1]) {
			t.Errorf("%q is not in %q", names[0], names[1])
		}
	}
	if HasTag("\u00dcbungen", "U\u0308bung") || HasTag("U\u0308bung", "U") {
		t.Error("a part of a word is no tag")
	}
}
