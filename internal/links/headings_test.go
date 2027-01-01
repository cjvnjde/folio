package links

import (
	"encoding/json/v2"
	"os"
	"slices"
	"testing"
)

func TestHeadings(t *testing.T) {
	for name, tc := range map[string]struct {
		text string
		want []Heading
	}{
		"both kinds":           {"😀\r\n\r\n## A **B** ##\r\n\r\nÜberblick\r\n---------\r\n", []Heading{{2, "A **B**", 9}, {2, "Überblick", 23}}},
		"after the properties": {"---\ntags: [trip]\nstatus: open\n---\n# Real\n", []Heading{{1, "Real", 36}}},
		"around a comment":     {"# One\n\n%%\n\n# Hidden\n\n%%\n\n# Two\n", []Heading{{1, "One", 2}, {1, "Two", 27}}},
		"after a stray mark":   {"20%% more\n\n# One\n", []Heading{{1, "One", 13}}},
		"in code":              {"~~~md\n# example\n~~~\n", nil},
		"empty":                {"#\n", nil},
	} {
		if got := Headings(tc.text); !slices.Equal(got, tc.want) {
			t.Errorf("%s: got %+v, want %+v", name, got, tc.want)
		}
	}
}

// The browser gives headings the same anchors: web/src/markdown/slugs.test.ts.
func TestHeadingSlugs(t *testing.T) {
	data, err := os.ReadFile("../../web/src/markdown/slugs.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct{ Title, Slug string }
	if err := json.Unmarshal(data, &cases, json.MatchCaseInsensitiveNames(true)); err != nil {
		t.Fatal(err)
	}
	slug := HeadingSlugs()
	for _, c := range cases {
		if got := slug(c.Title); got != c.Slug {
			t.Errorf("%q: got %q, want %q", c.Title, got, c.Slug)
		}
	}
}
