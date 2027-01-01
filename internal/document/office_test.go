package document_test

import "testing"

// A program writes the same thing once for each version that reads it, the best one first.
func TestOnlyOneFormOfTheSameThingIsRead(t *testing.T) {
	const ns = `xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`
	forms := func(choices, fallback string) string {
		return `<mc:AlternateContent ` + ns + `>` + choices + `<mc:Fallback>` + fallback + `</mc:Fallback></mc:AlternateContent>`
	}
	choice := func(content string) string { return `<mc:Choice Requires="new">` + content + `</mc:Choice>` }
	word := func(text string) string { return `<w:r><w:t>` + text + `</w:t></w:r>` }
	slide := func(text string) string { return `<a:r><a:t>` + text + `</a:t></a:r>` }
	shape := func(content string) string { return `<p:sp><p:txBody><a:p>` + content + `</a:p></p:txBody></p:sp>` }

	two := func(part func(string) string) string {
		return forms(choice(part("first"))+choice(part("second")), part("last"))
	}
	for name, got := range map[string]string{
		"a word":      wordText(t, nil, `<w:p>`+two(word)+`</w:p>`),
		"a paragraph": wordText(t, nil, two(wordParagraph)),
		"a shape":     slideText(t, "", two(func(text string) string { return shape(slide(text)) })),
		"a line":      slideText(t, "", shape(two(slide))),
	} {
		if got != "first" {
			t.Errorf("%s: %q", name, got)
		}
	}

	// Each thing has forms of its own.
	after := forms(choice(slide("one ")), slide("ONE ")) + forms("", slide("two"))
	if got := slideText(t, "", shape(after)); got != "one two" {
		t.Errorf("got %q", got)
	}
}
