package merge

import (
	"math/rand/v2"
	"reflect"
	"strings"
	"testing"
)

func TestLinesNameOnlyWhatChanged(t *testing.T) {
	a := "# Title\n\nOne.\n\nTwo.\n\nThree.\n"
	b := "# Title\n\nOne.\n\nNew.\n\nTwo!\n\nThree.\n"
	list := Lines(a, b)
	if got, ok := Patch(a, list); !ok || got != b {
		t.Errorf("%q %v", got, list)
	}
	for _, c := range list {
		if strings.Contains(c.Old+c.New, "Title") || strings.Contains(c.Old+c.New, "Three") {
			t.Errorf("%+v", c)
		}
	}
	if got := Lines("a\nb\nc\n", "a\nx\nc\n"); !reflect.DeepEqual(got, []LineChange{{2, "b\n", "x\n"}}) {
		t.Errorf("%+v", got)
	}
	if _, ok := Patch("other", list); ok {
		t.Error("another text was changed")
	}
}

func TestPatchUndoesNothingAndForgetsNothing(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	pick := []string{"one\n", "two\n", "\n", "- item\n", "```\ncode\n```\n", "| a |\n| - |\n", "ä 😀\n", "last"}
	text := func() string {
		var b strings.Builder
		for range r.IntN(12) {
			b.WriteString(pick[r.IntN(len(pick))])
		}
		return b.String()
	}
	for range 3000 {
		a, b := text(), text()
		if got, ok := Patch(a, Lines(a, b)); !ok || got != b {
			t.Fatalf("%q to %q: %q %+v", a, b, got, Lines(a, b))
		}
	}
}
