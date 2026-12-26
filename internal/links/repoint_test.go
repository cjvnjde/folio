package links

import "testing"

func TestRepoint(t *testing.T) {
	idx := NewIndex(map[string]string{
		"note": "trips/Rome.md", "old": "trips/assets/My cat.png", "new": "trips/assets/Edited image (2).png",
		"same": "Edited image.png", "other": "other.png",
	})
	for text, want := range map[string]string{
		"![cat](assets/My%20cat.png)":                       "![cat](assets/Edited%20image%20%282%29.png)",
		"![cat|300](<assets/My cat.png> \"Mine\")":          "![cat|300](<assets/Edited image (2).png> \"Mine\")",
		"![[My cat.png|500]]":                               "![[Edited image (2).png|500]]",
		"![[trips/assets/My cat.png]]":                      "![[trips/assets/Edited image (2).png]]",
		`<IMG alt="a > b" SRC='./assets/My%20cat.png' x=1>`: `<IMG alt="a > b" SRC='./assets/Edited%20image%20%282%29.png' x=1>`,
		"![other](../other.png) and text":                   "![other](../other.png) and text",
		"![cat][mine]":                                      "![cat][mine]",
	} {
		if got := idx.Repoint(text, "trips/Rome.md", "old", "new"); got != want {
			t.Errorf("%s\n got %s\nwant %s", text, got, want)
		}
	}
	// A short name that two files have needs its folder.
	if got := idx.Repoint("![[My cat.png]]", "trips/Rome.md", "old", "same"); got != "![[Edited image.png]]" {
		t.Error(got)
	}
	twice := NewIndex(map[string]string{"note": "Rome.md", "old": "a/cat.png", "new": "b/dog.png", "dog": "c/dog.png"})
	if got := twice.Repoint("![[cat.png]]", "Rome.md", "old", "new"); got != "![[b/dog.png]]" {
		t.Error(got)
	}
}
