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
}
