package links

import (
	"reflect"
	"testing"
)

func TestCitations(t *testing.T) {
	got := Citations("A claim [Site](https://a.example/x?a=1&amp;b=2 \"It says \\\"yes\\\" &amp; no\"), [plain](https://b.example), `[code](x \"y\")`,\n\n- [Note](Folder/My%20note.md '1 | 2') and [third](<Other note.md> \"3\")\n\n![picture](a.png \"4\")")
	want := []Citation{{"https://a.example/x?a=1&b=2", `It says "yes" & no`}, {"Folder/My%20note.md", "1 | 2"}, {"Other note.md", "3"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%q", got)
	}
}
