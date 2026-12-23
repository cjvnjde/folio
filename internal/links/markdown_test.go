package links

import "testing"

func TestMarkdownRelativeLinks(t *testing.T) {
	const from = "docs/start.md"
	for _, name := range []string{"docs/notes 🌱.md", "files/C++ guide (1).zip", "files/100% #1 [test]_*.png", "docs/é & Ü.pdf"} {
		idx := NewIndex(map[string]string{"from": from, "to": name})
		link := Markdown(from, name)
		if refs := idx.References(Read(link), from); len(refs) != 1 || refs[0].ID != "to" {
			t.Errorf("broken link for %q: %s -> %+v", name, link, refs)
		}
	}
}
