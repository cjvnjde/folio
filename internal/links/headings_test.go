package links

import (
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
