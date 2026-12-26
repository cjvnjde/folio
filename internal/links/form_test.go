package links

import (
	"strings"
	"testing"

	"golang.org/x/text/unicode/norm"
)

func TestAPlaceInTheFormOfAText(t *testing.T) {
	for _, tc := range []struct{ text, part, want string }{
		{"fu\u0308r U\u0308bungen", "Übungen", "U\u0308bungen"},
		{"fu\u0308r Übungen", "Übungen", "Übungen"},
		{"\u212Aelvin fu\u0308r alle", "für", "fu\u0308r"},
		{"Vie\u0302\u0323t Nam", "Việt", "Vie\u0302\u0323t"},
		{"\u1112\u1161\u11ab\u1100\u1173\u11af", "글", "\u1100\u1173\u11af"},
		// A letter stays whole, also if only its mark or only the letter was looked for.
		{"u\u0308x\u0302y", "\u0302y", "x\u0302y"},
		{"u\u0308x\u0302y", "x", "x\u0302"},
		{"u\u0308 y", "", ""},
	} {
		at := strings.Index(Form(tc.text), tc.part)
		if from, to := Written(tc.text, at, at+len(tc.part)); tc.text[from:to] != tc.want {
			t.Errorf("%q in %q is %q", tc.part, tc.text, tc.text[from:to])
		}
	}

	long := norm.NFD.String(strings.Repeat("Schöne Grüße aus Đà Nẵng, 한국 und 🌱 ", 200))
	text := long + "U\u0308bung" + long
	at := strings.Index(Form(text), "Übung")
	if from, to := Written(text, at, at+len("Übung")); from != len(long) || text[from:to] != "U\u0308bung" {
		t.Errorf("%d to %d instead of %d", from, to, len(long))
	}
}
