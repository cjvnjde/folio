package ai

import (
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"unicode/utf16"

	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

// patched does what the browser does with the edits.
func patched(t *testing.T, text string, edits []ProposedEdit) string {
	t.Helper()
	units, end := utf16.Encode([]rune(text)), 0
	var out []uint16
	for _, e := range edits {
		if e.From < end || string(utf16.Decode(units[e.From:e.To])) != e.Expected {
			t.Fatalf("the edit doesn't fit: %+v", e)
		}
		out = append(append(out, units[end:e.From]...), utf16.Encode([]rune(e.Replacement))...)
		end = e.To
	}
	return string(utf16.Decode(append(out, units[end:]...)))
}

func TestEditsOfSeveralCallsBecomeOneSet(t *testing.T) {
	random := rand.New(rand.NewPCG(1, 2))
	for range 3000 {
		const text = "ab🌱 cde é fgh\r\nij"
		d := newDraft(vault.Document{Text: text})
		for range 1 + random.IntN(5) {
			at := random.IntN(len(d.Text) + 1)
			to := min(len(d.Text), at+random.IntN(4))
			if !offset.Boundary(d.Text, at) || !offset.Boundary(d.Text, to) {
				continue
			}
			with := strings.Repeat("🚀x", random.IntN(3))
			want := d.Text[:at] + with + d.Text[to:]
			if d.apply([]tools.Edit{{Span: tools.Span{From: at, To: to}, Text: with}}); d.Text != want {
				t.Fatalf("%q, want %q", d.Text, want)
			}
		}
		if got := patched(t, text, d.proposed()); got != d.Text {
			t.Fatalf("%q, want %q: %+v", got, d.Text, d.edits)
		}
		for i := 1; i < len(d.edits); i++ {
			if d.edits[i].From <= d.edits[i-1].To {
				t.Fatalf("edits touch: %+v", d.edits)
			}
		}
	}
}

func TestTheSelectionGrowsWithItsEdits(t *testing.T) {
	d := newDraft(vault.Document{Text: "one two three"})
	selection := tools.Span{From: 4, To: 7}
	for _, step := range []struct {
		at         tools.Span
		with, want string
	}{
		{tools.Span{From: 7, To: 7}, "!", "two!"},
		{tools.Span{From: 4, To: 4}, "(", "(two!"},
		{tools.Span{From: 4, To: 9}, "2", "2"},
	} {
		d.apply([]tools.Edit{{Span: step.at, Text: step.with}})
		if now := d.now(selection); d.Text[now.From:now.To] != step.want {
			t.Errorf("%q, want %q", d.Text[now.From:now.To], step.want)
		}
	}
	d.apply([]tools.Edit{{Span: tools.Span{From: 4, To: 5}, Text: "two"}})
	if len(d.edits) != 0 || !slices.Equal(d.proposed(), nil) {
		t.Errorf("an edit that was undone is still there: %+v", d.edits)
	}
}

func TestTheSelectionStaysWithItsWords(t *testing.T) {
	for _, step := range []struct {
		at         tools.Span
		with, want string
	}{
		{tools.Span{From: 0, To: 3}, "1", "two three"},                                  // before it
		{tools.Span{From: 14, To: 18}, "4", "two three"},                                // after it
		{tools.Span{From: 0, To: 18}, "one two and three four", "two and three"},        // around it
		{tools.Span{From: 0, To: 7}, "a pair", "a pair three"},                          // over its start
		{tools.Span{From: 8, To: 18}, "all", "two all"},                                 // over its end
		{tools.Span{From: 0, To: 18}, "One two three four", "two three"},                // only elsewhere
		{tools.Span{From: 3, To: 14}, "", "one"[3:]},                                    // gone
		{tools.Span{From: 0, To: 18}, "Something that is new", "Something that is new"}, // all of it
	} {
		d := newDraft(vault.Document{Text: "one two three four"})
		d.apply([]tools.Edit{{Span: step.at, Text: step.with}})
		if now := d.now(tools.Span{From: 4, To: 13}); d.Text[now.From:now.To] != step.want {
			t.Errorf("%q: %q, want %q", d.Text, d.Text[now.From:now.To], step.want)
		}
	}
}
