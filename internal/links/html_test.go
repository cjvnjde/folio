package links

import (
	"strings"
	"testing"
)

func TestPathsInHTMLFollowMoves(t *testing.T) {
	before := map[string]string{
		"s": "docs/Page.md", "a": "docs/assets/a.png", "b": "media/b & c.png", "n": "docs/Plan.md", "same": "docs/x.png",
	}
	after := map[string]string{
		"s": "archive/2025/Page.md", "a": "docs/assets/a.png", "b": "media/d & 'e'.png", "n": "Next plan.md", "same": "archive/2025/x.png",
	}
	for _, tc := range []struct{ in, want string }{
		{`<img src="assets/a.png">`, `<img src="../../docs/assets/a.png">`},
		{`Text <IMG alt='a > b' SRC = 'assets/a.png' width=40/> text`, `Text <IMG alt='a > b' SRC = '../../docs/assets/a.png' width=40/> text`},
		{"<img\n  data-src=\"assets/a.png\"\n  src=assets/a.png\n  width=40>", "<img\n  data-src=\"assets/a.png\"\n  src=../../docs/assets/a.png\n  width=40>"},
		{`<p align="center"><img src="assets/a.png"><br><img src="assets/a.png"></p>`,
			`<p align="center"><img src="../../docs/assets/a.png"><br><img src="../../docs/assets/a.png"></p>`},
		{`<img src="../media/b &amp; c.png?raw=1">`, `<img src="../../media/d%20&amp;%20%27e%27.png?raw=1">`},
		{`<img src="../media/b%20&%20c.png">`, `<img src="../../media/d%20&amp;%20%27e%27.png">`},
		{`<a class="x" href="Plan.md#part">Plan</a> and ![x](assets/a.png)`,
			`<a class="x" href="../../Next%20plan.md#part">Plan</a> and ![x](../../docs/assets/a.png)`},
		{`<a href="Plan.md"><img src="assets/a.png"></a>`, `<a href="../../Next%20plan.md"><img src="../../docs/assets/a.png"></a>`},
		{"é 😀\n\n> <p>\n> <img\n> src=\"assets/a.png\">\n> </p>\n", "é 😀\n\n> <p>\n> <img\n> src=\"../../docs/assets/a.png\">\n> </p>\n"},
		{"- one\n\n  <div>\r\n\t<img src=\"assets/a.png\">\r\n  </div>\n", "- one\n\n  <div>\r\n\t<img src=\"../../docs/assets/a.png\">\r\n  </div>\n"},
		{"---\ntitle: x\n---\n<details>\n<summary><img src=\"assets/a.png\"></summary>\n\n![[docs/assets/a.png]]\n\n</details>\n",
			"---\ntitle: x\n---\n<details>\n<summary><img src=\"../../docs/assets/a.png\"></summary>\n\n![[docs/assets/a.png]]\n\n</details>\n"},
		// Folio writes underlined text as HTML.
		{`<u>[Plan](Plan.md)</u> <mark>![](assets/a.png)</mark>`, `<u>[Plan](../../Next%20plan.md)</u> <mark>![](../../docs/assets/a.png)</mark>`},
	} {
		if got := rewrite(tc.in, before["s"], after["s"], before, after); got != tc.want {
			t.Errorf("%q\n got %q\nwant %q", tc.in, got, tc.want)
		}
	}
	for _, literal := range []string{
		`<img src="x.png">`, `<img src="/docs/assets/a.png">`, // they still lead to the same file
		`<img src="https://example.com/assets/a.png"> <img src="//host/assets/a.png"> <img src="data:image/png;base64,AA/BB==">`,
		`<img src="missing.png"> <img src=""> <img src> <a href="#part">x</a> <a name="Plan.md">x</a>`,
		`<img alt="src='assets/a.png'"> <img title="<img src='assets/a.png'>">`,
		"`<img src=\"assets/a.png\">` <code>[[docs/Plan]]</code>",
		"```html\n<img src=\"assets/a.png\">\n```\n\n    <img src=\"assets/a.png\">\n",
		"<!-- <img src=\"assets/a.png\"> -->\n\na <!-- <img src=\"assets/a.png\"> --> b",
		"%% <img src=\"assets/a.png\"> %%\n\n%%\n\n<img src=\"assets/a.png\">\n\n%%\n",
		"<script>\nlet x = '<img src=\"assets/a.png\">'\n</script>\n",
		"<iframe srcdoc=\"<img src='assets/a.png'>\"></iframe>\n",
		`\<img src="assets/a.png">`, `<img src="assets/a.png"`, "<img src=\"assets/\na.png\">",
	} {
		if got := rewrite(literal, before["s"], after["s"], before, after); got != literal {
			t.Errorf("changed %q to %q", literal, got)
		}
	}
}

// Without quotes, some characters would end the tag.
func TestPathsWithoutQuotes(t *testing.T) {
	before, after := map[string]string{"a": "a.png"}, map[string]string{"a": "x=`1`.png"}
	want := "<img src=x%3D%601%60.png> <img src=\"x=`1`.png\">"
	if got := rewrite(`<img src=a.png> <img src="a.png">`, "n.md", "n.md", before, after); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestPathsInHTMLAreNotListedAsLinks(t *testing.T) {
	refs := references(`é <img src="a.png"> [[Plan]]`, "Page.md", map[string]string{"a": "a.png", "n": "Plan.md"})
	if len(refs) != 2 || refs[0].ID != "a" || !refs[0].Tag || refs[0].From != 2 || refs[1].ID != "n" || refs[1].Tag {
		t.Fatalf("got %#v", refs)
	}
}

// A long page of tags takes time in proportion to its length.
func TestManyTags(t *testing.T) {
	before, after := map[string]string{"a": "a.png"}, map[string]string{"a": "b.png"}
	text := "<div>\n" + strings.Repeat("<img alt=\"x\" src=\"a.png\"> <b x='\n", 20_000)
	if got := rewrite(text, "n.md", "n.md", before, after); !strings.Contains(got, "b.png") {
		t.Fatal("nothing changed")
	}
}
