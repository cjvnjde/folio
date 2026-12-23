package textpos

import (
	"testing"
	"unicode/utf16"
)

func TestUnits(t *testing.T) {
	for _, s := range []string{"", "plain", "a\r\nb", "Привіт", "🌱", "👨‍👩‍👧 é", "bad \xff byte"} {
		if got, want := Units(s), len(utf16.Encode([]rune(s))); got != want {
			t.Errorf("%q: got %d, want %d", s, got, want)
		}
	}
}
