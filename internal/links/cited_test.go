package links

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestCitations(t *testing.T) {
	const text = "A claim [Site](https://a.example/x?a=1&amp;b=2 \"It says \\\"yes\\\" &amp; no\"), [plain](https://b.example), `[code](x \"y\")`,\n\n- [Note](Folder/My%20note.md '1 | 2') and [third](<Other note.md> \"3\")\n\n![picture](a.png \"4\")"
	got := Citations(text)
	plain := text
	for i, c := range slices.Backward(got) {
		plain = plain[:c.From] + plain[c.To:]
		got[i].From, got[i].To = 0, 0
	}
	want := []Citation{{Target: "https://a.example/x?a=1&b=2", Quote: `It says "yes" & no`}, {Target: "Folder/My%20note.md", Quote: "1 | 2"}, {Target: "Other note.md", Quote: "3"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%+v", got)
	}
	if left := "A claim [Site](https://a.example/x?a=1&amp;b=2), [plain](https://b.example), `[code](x \"y\")`,\n\n- [Note](Folder/My%20note.md) and [third](<Other note.md>)\n\n![picture](a.png \"4\")"; plain != left {
		t.Error(plain)
	}
}

func TestTitlesWithBackslashes(t *testing.T) {
	for text, want := range map[string]string{
		`A claim [Site](https://a.example/x_(y) \"exact words\"), and [Note](<My note.md>  \"It says \"yes\" (twice)\" ).`: `A claim [Site](https://a.example/x_(y) "exact words"), and [Note](<My note.md>  "It says \"yes\" (twice)" ).`,
		"- **[Site](https://a.example \\\"one\\\") [Site](https://a.example \\\"two\\\")**":                                "- **[Site](https://a.example \"one\") [Site](https://a.example \"two\")**",
		"| a |\n| --- |\n| [Site](https://a.example \\\"one\\\") |":                                                        "| a |\n| --- |\n| [Site](https://a.example \"one\") |",
	} {
		if got := PlainTitles(text); got != want {
			t.Errorf("%s\n got %s\nwant %s", text, got, want)
		} else if len(Citations(got)) == 0 || strings.Contains(Citations(got)[0].Quote, `\`) {
			t.Errorf("%s: %+v", got, Citations(got))
		}
	}
	for _, text := range []string{
		`[Site](https://a.example "It says \"yes\"")`,
		"`[Site](https://a.example \\\"in code\\\")`",
		"```json\n{\"text\": \"[Site](https://a.example \\\"in code\\\")\"}\n```",
		`He (a \"friend\") said [this] and (that \"too\")`,
	} {
		if got := PlainTitles(text); got != text {
			t.Errorf("%s\n got %s", text, got)
		}
	}
}
