package links

import (
	"slices"
	"strings"
	"testing"
)

func names(tags []Tag) string {
	var out []string
	for _, t := range tags {
		out = append(out, t.Name)
	}
	return strings.Join(out, " ")
}

// web/src/markdown/tags.test.ts checks the same examples against the editor's grammar.
func TestTags(t *testing.T) {
	for _, tc := range []struct{ text, want string }{
		{"#trip and #family", "trip family"},
		{"see #trip/hiking, (#été) \"#日本\" #y1984", "trip/hiking été 日本 y1984"},
		{"#1984 #12 #- # #/x a#b x/#c &#35; \\#no", ""},
		{"#2024-01 #trip/ #a_b #🌱green", "2024-01 trip a_b 🌱green"},
		{"#Trip #trip #TRIP", "Trip"},
		{"## Plan #work\n\n- [ ] call #home\n> #quote\n> #second", "work home quote second"},
		{"**#bold** ==#marked== _#soft_ x=#fff", "bold marked soft_"},
		{"| a | b |\n| - | - |\n| #cell | x |", "cell"},
		{"`#code` $x$\n\n```\n#fence\n```\n\n    #indented", ""},
		{"[a #label](x.md) ![#alt](x.png) [[Page#head]] [[#head]]", ""},
		{"[see #todo] https://example.com/#part <!-- #hidden --> %%#secret%%", "todo"},
		{"---\ntags: [trip, \"#family\", two words, 7]\n---\n\nText #trip #new", "trip family new"},
		{"---\ntags: one, two three\n---\n", "one two three"},
		{"---\ntags:\n  - a/b\n  - c\n---\n", "a/b c"},
		{"---\ntitle: '#no'\n---\n", ""},
	} {
		if got := names(Tags(tc.text)); got != tc.want {
			t.Errorf("%q: got %q, want %q", tc.text, got, tc.want)
		}
	}
}

func TestTagPositions(t *testing.T) {
	const text = "---\r\ntags: [trip]\r\n---\r\n\r\n  Zoë 🌱 went\r\nand #back"
	tags := Tags(text)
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
	tags := Tags("Before\r\n" + line + "#trip " + line + "\r\nAfter")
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
