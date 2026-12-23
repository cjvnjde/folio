package merge

import (
	"math/rand/v2"
	"strings"
	"testing"
)

func randomWords(r *rand.Rand, most int) string {
	var b strings.Builder
	for range r.IntN(most + 1) {
		b.WriteString([]string{"tea ", "buy ", "[a](b.md) ", "🌱", "\r\n", "- ", "**x** "}[r.IntN(7)])
	}
	return b.String()
}

// retype replaces a random part of a text, at word boundaries.
func retype(r *rand.Rand, text string) string {
	words := strings.SplitAfter(text, " ")
	from := r.IntN(len(words) + 1)
	to := from + r.IntN(len(words)-from+1)
	return strings.Join(words[:from], "") + randomWords(r, 2) + strings.Join(words[to:], "")
}

// Whatever happened before, a client that had seen the current text gets
// exactly what it wrote, and so does one that wrote the current text itself.
func TestCurrentClientsAreNeverMerged(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	for range 5000 {
		versions := []string{randomWords(r, 5)}
		current, state, head := versions[0], State{}, stamp(0, "origin")
		for hour := range 6 {
			by := stamp(r.IntN(12), string(rune('a'+hour)))
			base := versions[r.IntN(len(versions))]
			incoming := retype(r, base)
			before := current
			current, state, _ = Combine(base, before, incoming, state, head, by)
			if base == before && current != incoming || incoming == before && current != before {
				t.Fatalf("base %q, current %q and incoming %q gave %q", base, before, incoming, current)
			}
			head = by
			versions = append(versions, incoming, current)
		}
	}
}

func TestEditsOfSeparateLinesSurvive(t *testing.T) {
	r := rand.New(rand.NewPCG(3, 4))
	for range 5000 {
		lines := make([]string, 7)
		for i := range lines {
			lines[i] = "line " + strings.Repeat(string(rune('a'+i)), 3)
		}
		// One line between the two stays as it is.
		first := r.IntN(5)
		second := first + 2 + r.IntN(5-first)
		edit := func(changed ...int) string {
			out := append([]string{}, lines...)
			for _, i := range changed {
				out[i] = "changed " + lines[i]
			}
			return strings.Join(out, "\n")
		}
		a := operation{edit(), edit(first), stamp(9, "a")}
		b := operation{edit(), edit(second), stamp(10, "b")}
		want := edit(first, second)
		if got := replay(t, edit(), a, b); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
		if got := replay(t, edit(), b, a); got != want {
			t.Fatalf("in the other order: got %q, want %q", got, want)
		}
	}
}
