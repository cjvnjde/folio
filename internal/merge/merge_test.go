package merge

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func stamp(hour int, device string) Stamp {
	return Stamp{At: time.Date(2026, time.December, 18, hour, 0, 0, 0, time.UTC), Device: device, Seq: int64(hour)}
}

type operation struct {
	base, text string
	by         Stamp
}

func replay(t *testing.T, base string, edits ...operation) string {
	t.Helper()
	current := base
	var state State
	head := stamp(8, "origin")
	for _, op := range edits {
		result, next, _ := Combine(op.base, current, op.text, state, head, op.by)
		data, err := json.Marshal(next)
		if err != nil {
			t.Fatal(err)
		}
		state = State{}
		if err := json.Unmarshal(data, &state); err != nil {
			t.Fatal(err)
		}
		current, head = result, op.by
	}
	return current
}

func TestOfflineChains(t *testing.T) {
	for _, tc := range []struct{ name, base, laptop, desktop, final, want string }{
		{"Scoring", "# Scoring\n\nThreshold is 60%.\nReviewer is Alex.\n", "# Scoring\n\nThreshold is 70%.\nReviewer is Alex.\n", "# Scoring\n\nThreshold is 75%.\nReviewer is Alex.\n", "# Scoring\n\nThreshold is 70%.\nReviewer is Sam.\n", "# Scoring\n\nThreshold is 75%.\nReviewer is Sam.\n"},
		{"Title and footer", "# Original\n\nFooter", "# Laptop\n\nFooter", "# Desktop\n\nFooter", "# Laptop\n\nUpdated", "# Desktop\n\nUpdated"},
		{"Deletion tombstone", "alpha beta gamma", "alpha gamma", "alpha delta gamma", "alpha omega", "alpha delta omega"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := operation{tc.base, tc.laptop, stamp(9, "laptop")}
			b := operation{tc.base, tc.desktop, stamp(10, "desktop")}
			c := operation{tc.laptop, tc.final, stamp(11, "laptop")}
			for i, order := range [][]operation{{a, b, c}, {a, c, b}, {b, a, c}} {
				if got := replay(t, tc.base, order...); got != tc.want {
					t.Errorf("order %d: got %q; want %q", i, got, tc.want)
				}
			}
		})
	}
}

func TestConcurrentChanges(t *testing.T) {
	for _, tc := range []struct{ name, base, a, b, want string }{
		{"Independent words", "start middle finish", "first middle finish", "start middle last", "first middle last"},
		{"Same phrase", "use three criteria.", "use four criteria.", "use two criteria.", "use two criteria."},
		{"Same boundary", "alpha beta", "alpha red beta", "alpha blue beta", "alpha blue beta"},
		{"Identical insertion", "x y", "x new y", "x new y", "x new y"},
		{"Adjacent changes", "x y", "x new y", "x z", "x new z"},
		{"Digits", "60%", "70%", "65%", "65%"},
		{"Interior corrections", "abcdef", "abXdef", "abcdYf", "abXdYf"},
		{"Unspaced text", "猫吃鱼", "狗吃鱼", "猫吃肉", "狗吃肉"},
		{"Reference destination", "[id]: dir/x.md", "[id]: new/x.md", "[id]: dir/y.md", "[id]: dir/y.md"},
		{"Emoji", "A\r\n😀 B", "A\r\n🦊 B", "A\r\n😀 C", "A\r\n🦊 C"},
		{"Destination", "[link](dir/x.md)", "[one](new/x.md)", "[link](dir/y.md)", "[one](dir/y.md)"},
		{"Image", "![photo](dir/img(1).jpg)", "![photo](new/img(1).jpg)", "![photo](dir/img(2).jpg)", "![photo](dir/img(2).jpg)"},
		{"Wiki", "![[dir/image.jpg|200]]", "![[new/image.jpg|200]]", "![[dir/image.jpg|400]]", "![[dir/image.jpg|400]]"},
		{"Math", "Here $a + b$.", "See $x + b$.", "Here $a + y$.", "See $a + y$."},
		{"Display math", "$$\na +\nb\n$$\n", "$$\nx +\nb\n$$\n", "$$\na +\ny\n$$\n", "$$\na +\ny\n$$\n"},
		{"Fence", "```go\na\nb\n```\n", "```go\nx\nb\n```\n", "```go\na\ny\n```\n", "```go\na\ny\n```\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := operation{tc.base, tc.a, stamp(9, "a")}
			b := operation{tc.base, tc.b, stamp(10, "b")}
			for i, order := range [][]operation{{a, b}, {b, a}} {
				if got := replay(t, tc.base, order...); got != tc.want {
					t.Errorf("order %d: got %q; want %q", i, got, tc.want)
				}
			}
		})
	}
}

func TestThreeContenders(t *testing.T) {
	for _, tc := range []struct{ name, base, a, b, c, want string }{
		{"Original stamps", "red and blue", "green and blue", "white and blue", "red and black", "white and black"},
		{"Bridge loses", "a b c", "x b c", "middle", "a b z", "x b z"},
		{"Duplicate latest", "a b", "a x b", "a y b", "a x b", "a x b"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := operation{tc.base, tc.a, stamp(9, "a")}
			b := operation{tc.base, tc.b, stamp(10, "b")}
			c := operation{tc.base, tc.c, stamp(11, "c")}
			for i, order := range [][]operation{{a, b, c}, {a, c, b}, {b, a, c}, {b, c, a}, {c, a, b}, {c, b, a}} {
				if got := replay(t, tc.base, order...); got != tc.want {
					t.Errorf("order %d: got %q; want %q", i, got, tc.want)
				}
			}
		})
	}
}

func TestClockOrdering(t *testing.T) {
	a := operation{"base", "one", stamp(11, "a")}
	b := operation{"one", "two", stamp(9, "b")}
	if got := replay(t, "base", a, b); got != "two" {
		t.Fatalf("causal successor lost: %q", got)
	}
	b = operation{"base", "two", stamp(11, "b")}
	if got := replay(t, "base", b, a); got != "two" {
		t.Fatalf("device tie-break lost: %q", got)
	}
	b.by.Device = "a"
	b.by.Seq++
	if got := replay(t, "base", b, a); got != "two" {
		t.Fatalf("sequence tie-break lost: %q", got)
	}
}

// The last device already saw both edits, so its text must not get them again.
func TestSameTextTwiceStaysAsItIs(t *testing.T) {
	const base = "tea tea "
	got := replay(t, base,
		operation{base, "tea ", stamp(9, "b")},
		operation{"tea ", "buy tea ", stamp(10, "b")},
		operation{base, "buy tea ", stamp(11, "a")},
	)
	if got != "buy tea " {
		t.Fatalf("got %q", got)
	}
}

// Without a limit this takes minutes.
func TestLongLineOfOpenBrackets(t *testing.T) {
	for _, bracket := range []string{"[", "](", "[["} {
		base := strings.Repeat(bracket, 1<<17/len(bracket))
		a := operation{base, "first " + base, stamp(9, "a")}
		b := operation{base, base + " last", stamp(10, "b")}
		if got := replay(t, base, a, b); got != "first "+base+" last" {
			t.Fatalf("%s: lost an edit", bracket)
		}
	}
}
