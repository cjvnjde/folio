package links

import (
	"slices"
	"testing"
)

func TestFilesOfANote(t *testing.T) {
	idx := NewIndex(map[string]string{
		"source": "docs/Page.md", "note": "docs/Plan.md", "folder": "docs.md",
		"a": "docs/a.png", "b": "media/b & c.png", "one": "x/Twin.png", "two": "y/Twin.png",
	})
	for _, tc := range []struct {
		text string
		want []string
	}{
		{"![](a.png) [[Plan]] ![[a.png|40]] [again](Plan.md#part)", []string{"a", "note"}},
		{"---\ncover: \"[[a.png]]\"\n---\n", []string{"a"}},
		// Backlinks and moves leave these out.
		{"<u>[[Plan]]</u> <mark>![](a.png)</mark>", []string{"note", "a"}},
		{`<img alt="A" src="a.png" width="40">`, []string{"a"}},
		{"<p><IMG\nsrc = '../media/b%20&amp;%20c.png'></p>", []string{"b"}},
		{`<a class="x" href="/docs/Plan.md#part">Plan</a>`, []string{"note"}},
		// They lead to another site, to several files or nowhere.
		{`<img src="https://example.com/a.png"> <img src=""> <a href="#part">x</a>`, nil},
		{"![[Twin.png]] ![](missing.png) %% [[Plan]] %% `[[Plan]]`", nil},
	} {
		t.Run(tc.text, func(t *testing.T) {
			if got := idx.Files(tc.text, "docs/Page.md"); !slices.Equal(got, tc.want) {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}
