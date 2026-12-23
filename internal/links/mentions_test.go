package links

import (
	"slices"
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
