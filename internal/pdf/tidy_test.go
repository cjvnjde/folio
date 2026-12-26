package pdf

import "testing"

func TestTidy(t *testing.T) {
	for text, want := range map[string]string{
		"effec\x02tive and\r\nEnglish\x02to-German \r\n\r\n\r\n\r\nend ": "effective and\nEnglish-to-German\n\nend",
		"soft\u00adly \x00\ufffe": "softly",
	} {
		if got := tidy(text); got != want {
			t.Errorf("%q", got)
		}
	}
}
