package links

import (
	"slices"
	"strings"
	"testing"
)

// Losing the last mention of an attachment deletes it.
func TestMentionsNextToOtherLetters(t *testing.T) {
	for _, tc := range []struct {
		text string
		want bool
	}{
		{"見て図表.pngを", true},
		{"図表.png", true},
		{"/api/assets/an-id_1の画像", true},
		{"/api/assets/an-id_1", true},
		{"/api/assets/an-id_12", false},
	} {
		m := Mentions{}
		m.Add("an-id_1", "assets/図表.png")
		var kept []string
		m.Scan(tc.text, func(id string) { kept = append(kept, id) })
		if got := slices.Contains(kept, "an-id_1"); got != tc.want {
			t.Errorf("%q: got %v", tc.text, kept)
		}
	}
	for text, want := range map[string]bool{"see _photo.png_": true, "myphoto.png": false} {
		m := Mentions{}
		m.Add("photo", "photo.png")
		found := false
		m.Scan(text, func(string) { found = true })
		if found != want {
			t.Errorf("%q: got %v", text, found)
		}
	}
}

// What a long file mentions near its start is still known at its end: the
// reader goes on with the same memory.
func TestMentionsOfALongFileStayAsFound(t *testing.T) {
	text := "see /api/assets/abc123def456 and " + strings.Repeat("lorem ipsum dolor sit amet\n", 4000)
	mentioned := map[string]bool{}
	if err := (Mentions{}).ScanReader(strings.NewReader(text), func(id string) { mentioned[id] = true }); err != nil {
		t.Fatal(err)
	}
	if !mentioned["abc123def456"] || len(mentioned) != 1 {
		t.Fatalf("%v", mentioned)
	}
}

// A name can hold "ü" as one letter or as an "u" with a mark, which look the same.
// Files from a Mac often have the second form, and what people type the first.
func TestMentionsWithEitherFormOfAnAccent(t *testing.T) {
	one, two := "\u00dcbung.png", "U\u0308bung.png"
	for _, tc := range []struct{ file, text string }{
		{two, "![](" + one + ")"},
		{one, "![](" + two + ")"},
		{two, "![](%C3%BCbung.png)"},
	} {
		m := Mentions{}
		m.Add("file", "assets/"+tc.file)
		found := false
		m.Scan(tc.text, func(string) { found = true })
		if !found {
			t.Errorf("%+q is not found in %+q", tc.file, tc.text)
		}
	}
}
