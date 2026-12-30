package links

import (
	"encoding/json/v2"
	"os"
	"reflect"
	"testing"

	"folio/internal/offset"
)

// web/src/editor/parts/blockMarks.test.ts checks the same file: the marks of the blocks of
// a text, with their UTF-16 offsets. The browser has to find a size where the server left it.
func TestMarksOfTheBrowser(t *testing.T) {
	data, err := os.ReadFile("../../web/src/editor/parts/blockMarks.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name   string `json:"name"`
		Text   string `json:"text"`
		Blocks []struct {
			From  int     `json:"from"`
			To    int     `json:"to"`
			File  *string `json:"file"`
			Start *string `json:"start"`
			Nth   int     `json:"nth"`
		} `json:"blocks"`
	}
	if err := json.Unmarshal(data, &cases); err != nil || len(cases) == 0 {
		t.Fatal(err)
	}
	for _, tc := range cases {
		blocks := NewBlocks(tc.Text)
		for _, b := range tc.Blocks {
			from, _ := offset.Bytes(tc.Text, b.From)
			to, _ := offset.Bytes(tc.Text, b.To)
			want := Mark{b.File, b.Start, b.Nth}
			if got := blocks.At(from, to); !reflect.DeepEqual(got, want) {
				t.Errorf("%s: at %d got %s, want %s", tc.Name, b.From, show(got), show(want))
			}
			if at, nth, ok := blocks.Find(want); !ok || at != from || nth != b.Nth {
				t.Errorf("%s: found %s at %d (%d, %v), want %d", tc.Name, show(want), at, nth, ok, from)
			}
		}
	}
}

func show(m Mark) string {
	text, _ := json.Marshal(m)
	return string(text)
}

func TestBlocksFindNegativeNth(t *testing.T) {
	blocks := NewBlocks("![[a.png]]")
	file := "a.png"
	if _, _, ok := blocks.Find(Mark{File: &file, Nth: -1}); ok {
		t.Fatal("expected negative Nth to return not found")
	}
}
