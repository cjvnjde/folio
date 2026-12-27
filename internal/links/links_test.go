package links

import (
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
)

func references(text, source string, paths map[string]string) []Reference {
	return NewIndex(paths).References(Read(text), source)
}

func rewrite(text, from, to string, before, after map[string]string) string {
	return NewIndex(before).Rewrite(text, from, to, NewIndex(after))
}

func TestResolution(t *testing.T) {
	idx := NewIndex(map[string]string{
		"source": "docs/Page.md", "root": "Plan.md", "sibling": "docs/Plan.md",
		"near": "docs/Spec.md", "far": "work/Spec.md", "only": "work/Other.md",
		"a": "work/a/Logo.png", "b": "work/b/Logo.png", "asset": "media/My + File.png",
	})
	for _, tc := range []struct{ text, id string }{
		{"[[Plan]]", "root"}, {"[plan](Plan.md)", "sibling"}, {"[[./Plan]]", "sibling"},
		{"[[Spec#^point|title]]", "near"}, {"![[work/Spec]]", "far"}, {"[[Other]]", "only"},
		{"[[#Section]]", "source"}, {"[h](#part)", "source"}, {"[h](/Plan.md)", "root"},
		{"![x](../media/My%20+%20File.png?raw=1#size)", "asset"},
		{"![[Logo.png|480]]", ""}, {"[not wiki](Other.md)", ""}, {"[[spec]]", ""},
		{"[x](../../Plan.md)", ""}, {"[x](//host/Plan.md)", ""}, {"[[work%2FSpec]]", ""},
		{"[x](mailto:Plan.md)", ""}, {"[x](https://test/Plan.md)", ""},
	} {
		t.Run(tc.text, func(t *testing.T) {
			refs := idx.References(Read(tc.text), "docs/Page.md")
			if tc.id == "" && len(refs) == 0 {
				return
			}
			if len(refs) != 1 || refs[0].ID != tc.id || refs[0].From != 0 {
				t.Fatalf("got %#v, want %q", refs, tc.id)
			}
		})
	}
}

func TestMovePreservesSyntax(t *testing.T) {
	before := map[string]string{"s": "docs/Page.md", "n": "docs/My Note.md", "a": "docs/photo.png"}
	after := map[string]string{"s": "docs/Page.md", "n": "new/Next One.md", "a": "art/My photo.png"}
	input := "![[ My Note#^item-id|caption ]]  [[docs/My Note\\|alias]]\r\n" +
		"[My Note.md](<My Note.md#H>  \"caption\") ![photo.png](photo.png?raw=1#x)\r\n" +
		"[title `](My%20Note.md)`](My%20Note.md#%C3%A9 'My Note.md')  "
	want := "![[ Next One#^item-id|caption ]]  [[new/Next One\\|alias]]\r\n" +
		"[My Note.md](<../new/Next One.md#H>  \"caption\") ![photo.png](../art/My%20photo.png?raw=1#x)\r\n" +
		"[title `](My%20Note.md)`](../new/Next%20One.md#%C3%A9 'My Note.md')  "
	if got := rewrite(input, before["s"], after["s"], before, after); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// A space at the start of a link is no part of the name.
func TestNameThatStartsWithASpace(t *testing.T) {
	before, after := map[string]string{"a": "old/ my plan.pdf"}, map[string]string{"a": " my plan.pdf"}
	got := rewrite("[[old/ my plan.pdf|x]]", "n.md", "n.md", before, after)
	if want := "[[%20my plan.pdf|x]]"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	if refs := references(got, "n.md", after); len(refs) != 1 || refs[0].ID != "a" {
		t.Fatalf("%q leads to %#v", got, refs)
	}
}

func TestRelativeMovesAndAmbiguity(t *testing.T) {
	before := map[string]string{"s": "one/Page.md", "a": "one/A.md", "b": "two/A.md", "c": "one/C.md", "z": "three/Z.md", "z2": "four/Z.md"}
	after := map[string]string{"s": "two/Page.md", "a": "one/A.md", "b": "two/A.md", "c": "two/C.md", "z": "three/Y.md", "z2": "four/Z.md"}
	input := "[[A|a]] [A](./A.md) [C](./C.md) [[Z]] [[#Heading]] [ext](https://host/one/A.md)"
	want := "[[one/A|a]] [A](../one/A.md) [C](./C.md) [[Z]] [[#Heading]] [ext](https://host/one/A.md)"
	if got := rewrite(input, before["s"], after["s"], before, after); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestCodeCommentsAndHTML(t *testing.T) {
	literal := "---\ntitle: 'Example [[Old]]'\n---\n" +
		"`[[Old]]` `` [code](Old.md) ` `` \\[[Old]] \\[x](Old.md)\n\n" +
		"> ~~~md\n> [[Old]] [x](Old.md)\n> ~~~\n\n    [x](Old.md)\n\n" +
		"a <!-- [[Old]] [x](Old.md) --> b <code>[[Old]]</code>\n" +
		"%% [[Old]]\n[x](Old.md) %%\n\n" +
		"<div title='[[Old]]'>\n[x](Old.md)\n</div>\n\n"
	before := map[string]string{"o": "Old.md"}
	after := map[string]string{"o": "New.md"}
	input := literal + "[[Old]]"
	if refs := references(input, "test.md", before); len(refs) != 1 || refs[0].From != len(literal) {
		t.Fatalf("unexpected refs %#v", refs)
	}
	if got := rewrite(input, "test.md", "test.md", before, after); got != literal+"[[New]]" {
		t.Fatalf("unexpected rewrite %q", got)
	}
}

func TestCommentedReferenceDefinitionStaysLiteral(t *testing.T) {
	const input = "---\nstatus: active\n---\n[read][id]\n\n%%\n\n[id]: <Old.md>\n\n%%\n"
	before := map[string]string{"o": "Old.md"}
	if refs := references(input, "Index.md", before); len(refs) != 0 {
		t.Fatal(refs)
	}
	if got := rewrite(input, "Index.md", "Index.md", before, map[string]string{"o": "New.md"}); got != input {
		t.Fatalf("rewrote a comment: %q", got)
	}
}

func TestReferenceLinksAndUTF16(t *testing.T) {
	input := "\U0001D11Eé [first][Note] ![Note][]\r\n\r\n[NOTE]:\r\n  <Old.md#top> \"Old.md\"\r\n[Note]: Old.md\r\n"
	before := map[string]string{"o": "Old.md"}
	after := map[string]string{"o": "New.md"}
	refs := references(input, "p.md", before)
	if len(refs) != 2 || refs[0].From != 4 || refs[1].From != 18 || refs[1].Excerpt != "\U0001D11Eé [first][Note] ![Note][]" {
		t.Fatalf("got %#v", refs)
	}
	want := strings.Replace(input, "Old.md#top", "New.md#top", 1)
	if got := rewrite(input, "p.md", "p.md", before, after); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestEmptyTargetsDoNotBecomeSelfLinks(t *testing.T) {
	const prefix = "---\nx: y\n---\n# Title\n[x]() [x](<>) "
	refs := references(prefix+"[x](#Heading)", "N.md", map[string]string{"n": "N.md"})
	if len(refs) != 1 || refs[0].ID != "n" || refs[0].From != len(prefix) {
		t.Fatalf("got %#v", refs)
	}
}

func TestEscapedFilenameSurvivesDirectoryChanges(t *testing.T) {
	before := map[string]string{"a": "old/é.md", "b": "東京.md", "c": "old/same/See.md"}
	after := map[string]string{"a": "é.md", "b": "new/東京.md", "c": "old/new/same/See.md"}
	input := "[a](old/%c3%a9.md) [b](%e6%9d%b1%e4%ba%ac.md) [c](old/same/%53ee.md)"
	want := "[a](%c3%a9.md) [b](new/%e6%9d%b1%e4%ba%ac.md) [c](old/new/same/%53ee.md)"
	if got := rewrite(input, "X.md", "X.md", before, after); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestFilenameThatReadsLikeAnEntity(t *testing.T) {
	before := map[string]string{"a": "a.md"}
	after := map[string]string{"a": "Q&amp;A & R&D.md"}
	input := `[](a.md) [](<a.md>) [[a]] <a href="a.md">a</a>`
	want := `[](Q%26amp;A%20&%20R&D.md) [](<Q%26amp;A & R&D.md>) [[Q&amp;A & R&D]] <a href="Q&amp;amp;A%20&amp;%20R&amp;D.md">a</a>`
	got := rewrite(input, "X.md", "X.md", before, after)
	if got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	if refs := references(got, "X.md", after); len(refs) != 4 {
		t.Errorf("not all links lead to the file: %+v", refs)
	}
}

func TestFilenameThatReadsLikeAnEquation(t *testing.T) {
	before := map[string]string{"a": "Budget $.md"}
	after := map[string]string{"a": "Budget US$.md"}
	input := "[Budget $](Budget%20%24.md)\n\n[$](<Budget $.md>)\n\n[[Budget $]]"
	want := "[Budget $](Budget%20US%24.md)\n\n[$](<Budget US%24.md>)\n\n[[Budget US$]]"
	got := rewrite(input, "X.md", "X.md", before, after)
	if got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	if refs := references(got, "X.md", after); len(refs) != 3 {
		t.Errorf("not all links lead to the file: %+v", refs)
	}
}

func TestFilenameWithABlankAtItsStartOrEnd(t *testing.T) {
	before := map[string]string{"a": "Plan.md", "b": "docs/Day.md"}
	after := map[string]string{"a": "Plan .md", "b": "docs/ Day \u00a0.md"}
	input := "[[Plan]] [[Plan#Part|a]] [[docs/Day]] [[Day|b]] [c](Plan.md)"
	want := "[[Plan%20]] [[Plan%20#Part|a]] [[docs/ Day %C2%A0]] [[%20Day %C2%A0|b]] [c](Plan%20.md)"
	got := rewrite(input, "X.md", "X.md", before, after)
	if got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	if refs := references(got, "X.md", after); len(refs) != 5 {
		t.Errorf("not all links lead to the file: %+v", refs)
	}
}

func TestEncodingAndNestedLinks(t *testing.T) {
	before := map[string]string{"p": "Images/é.png", "n": "N(1).md"}
	after := map[string]string{"p": "Archive/é.png", "n": "Next(2).md"}
	input := `[![x](Images/%c3%a9.png)](N\(1\).md)`
	want := `[![x](Archive/%c3%a9.png)](Next\(2\).md)`
	if got := rewrite(input, "X.md", "X.md", before, after); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	refs := references(strings.Repeat("é", 500)+want, "X.md", after)
	var ids []string
	for _, r := range refs {
		ids = append(ids, r.ID)
		if !utf8.ValidString(r.Excerpt) || len(r.Excerpt) > 200 || !strings.Contains(r.Excerpt, "Archive") {
			t.Fatalf("invalid excerpt %q", r.Excerpt)
		}
	}
	if !slices.Equal(ids, []string{"n", "p"}) {
		t.Fatalf("got target IDs %v", ids)
	}
}

func TestRenameUsesOriginalSourceSpans(t *testing.T) {
	before := map[string]string{"a": "R&D.md"}
	after := map[string]string{"a": "Plan B.md"}
	input := "\uFEFF---\r\nrelated: ['😀', '[[R&D]]'] # [[R&D]]\r\n---\r\n" +
		"[R&D][] and ![R&D] and [here](R&amp;D.md) [^1]\r\n\r\n" +
		"[R&D]: <R&D.md#section> \"R&D.md\"\r\n\r\n[^1]: [[R&D]]\n"
	want := "\uFEFF---\r\nrelated: ['😀', '[[Plan B]]'] # [[R&D]]\r\n---\r\n" +
		"[R&D][] and ![R&D] and [here](Plan%20B.md) [^1]\r\n\r\n" +
		"[R&D]: <Plan B.md#section> \"R&D.md\"\r\n\r\n[^1]: [[Plan B]]\n"
	if got := rewrite(input, "Index.md", "Index.md", before, after); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestPropertyLinksAndShadowedNames(t *testing.T) {
	before := map[string]string{"n": "P/Topic.md", "o": "Old.md"}
	after := map[string]string{"n": "P/Topic.md", "o": "New.md", "r": "Topic.md"}
	input := "---\r\nproject: \"[[Old#Plan|p]]\" # [[Old]]\r\nrelated: ['[[Topic]]', \"![[Old]]\"]\r\n---\r\n[[Topic]]"
	want := "---\r\nproject: \"[[New#Plan|p]]\" # [[Old]]\r\nrelated: ['[[P/Topic]]', \"![[New]]\"]\r\n---\r\n[[P/Topic]]"
	if got := rewrite(input, "P/Index.md", "P/Index.md", before, after); got != want {
		t.Fatalf("got %q", got)
	}
	if got := references(input, "P/Index.md", before); len(got) != 4 {
		t.Fatal(got)
	}
}

// The browser shows both as ordinary text with links after it.
func TestLinksAfterARuleAndAStrayPercentMark(t *testing.T) {
	before := map[string]string{"o": "Old.md"}
	after := map[string]string{"o": "New.md"}
	for _, input := range []string{
		"---\n\nSee [[Old]]\n\n---\nand [[Old]]\n",
		"---\nSee [[Old]]\n---\n",
		"Prices rose 20%% in a year.\n\nSee [[Old]] and [x](Old.md)\n",
		"%%hidden%% then 5%% more [[Old]]",
	} {
		want := strings.ReplaceAll(input, "Old", "New")
		if got := rewrite(input, "n.md", "n.md", before, after); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}

// A file from a Mac can have a "u" with a separate mark where the note has "ü".
// Its links still follow it, and what stays the same in them stays as it is written.
func TestMovesWithEitherFormOfAnAccent(t *testing.T) {
	const one, two = "\u00dcbung", "U\u0308bung"
	for _, tc := range []struct {
		name          string
		before, after map[string]string
		text, want    string
	}{
		{
			"another folder",
			map[string]string{"n": two + ".md", "p": "Bilder/" + two + ".png"},
			map[string]string{"n": "Archiv/" + two + ".md", "p": "Fotos/" + two + ".png"},
			"[[" + one + "|x]] [a](" + one + ".md#h) ![[Bilder/" + one + ".png]] ![b](Bilder/%c3%9cbung.png)",
			"[[" + one + "|x]] [a](Archiv/" + one + ".md#h) ![[Fotos/" + one + ".png]] ![b](Fotos/%c3%9cbung.png)",
		},
		{
			"another name in a folder that stays",
			map[string]string{"n": two + "/Alt.md"},
			map[string]string{"n": two + "/Neu.md"},
			"[[" + one + "/Alt]] [a](%C3%9Cbung/Alt.md)",
			"[[" + one + "/Neu]] [a](%C3%9Cbung/Neu.md)",
		},
		{
			"a name without its extension",
			map[string]string{"n": one + ".md"},
			map[string]string{"n": "Plan.md"},
			"[[" + two + "]] [[" + two + ".md]]",
			"[[Plan]] [[Plan.md]]",
		},
		{
			"only the form",
			map[string]string{"n": one + ".md"},
			map[string]string{"n": two + ".md"},
			"[[" + one + "]] [a](" + one + ".md)",
			"[[" + one + "]] [a](" + one + ".md)",
		},
		{
			"beside a file that has the form of the link",
			map[string]string{"n": two + ".md"},
			map[string]string{"n": "Archiv/" + two + ".md", "other": "Archiv/" + one + ".md"},
			"[[" + one + "]] [a](" + one + ".md)",
			"[[" + two + "]] [a](Archiv/" + two + ".md)",
		},
	} {
		if got := rewrite(tc.text, "Index.md", "Index.md", tc.before, tc.after); got != tc.want {
			t.Errorf("%s:\n got %+q\nwant %+q", tc.name, got, tc.want)
		}
	}
}
