package merge

import "testing"

func TestSlice(t *testing.T) {
	const text = "a😀\r\nβ"
	for _, tc := range []struct {
		from, to int
		want     string
	}{
		{0, 1, "a"}, {1, 3, "😀"}, {3, 5, "\r\n"}, {5, 6, "β"}, {6, 6, ""}, {0, 6, text},
	} {
		if got, err := Slice(text, tc.from, tc.to); err != nil || got != tc.want {
			t.Errorf("[%d:%d] got %q, %v; want %q", tc.from, tc.to, got, err, tc.want)
		}
	}
	for _, pair := range [][2]int{{-1, 1}, {1, 0}, {3, 7}, {0, 2}, {2, 3}, {4, 5}, {3, 4}, {7, 7}} {
		if got, err := Slice(text, pair[0], pair[1]); err == nil {
			t.Errorf("accepted %v: %q", pair, got)
		}
	}
	if _, err := Slice("bad\xff", 0, 1); err == nil {
		t.Error("accepted invalid encoding")
	}
}

func TestReanchor(t *testing.T) {
	for _, tc := range []struct {
		name, before, after, quote, prefix, suffix string
		from, to, want                             int
	}{
		{"CRLF and surrogate", "😀\r\nABC", "🦊\r\n😀\r\nABC", "😀\r\nA", "", "", 0, 5, 4},
		{"Boundary inserts", "abc", "(abc)", "abc", "", "", 0, 3, 1},
		{"Second occurrence", "one two one", "zero one two one", "one", "", "", 8, 11, 13},
		{"Context", "the cat slept", "a cat woke; the cat slept", "cat", "the ", " slept", 4, 7, 16},
		{"Moved", "one two three", "three one two", "three", "", "", 8, 13, 0},
		{"Ambiguous", "cat", "cat cat", "cat", "", "", 0, 3, -1},
		{"Deleted duplicate", "a cat and a cat", "a dog and a cat", "cat", "a ", " and", 2, 5, -1},
		{"Lost context", "cat cat", "cat", "cat", "", "", 0, 3, -1},
		{"Ambiguous overlapping", "aa", "aaa", "aa", "", "", 0, 2, -1},
		{"Missing", "cat", "dog", "cat", "", "", 0, 3, -1},
		{"Changed inside", "red fox", "red swift fox", "red fox", "", "", 0, 7, -1},
		{"Stale offsets", "cat dog", "cat dog", "dog", "", "", 0, 3, -1},
		{"Broken pair", "😀", "😀", "😀", "", "", 0, 1, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			from, to, ok := Reanchor(tc.before, tc.after, tc.from, tc.to, tc.quote, tc.prefix, tc.suffix)
			if tc.want < 0 {
				if ok {
					t.Fatalf("unsafe match [%d:%d]", from, to)
				}
				return
			}
			got, err := Slice(tc.after, from, to)
			if !ok || from != tc.want || got != tc.quote || err != nil {
				t.Fatalf("got [%d:%d] %q, ok=%t, err=%v; want %q at %d", from, to, got, ok, err, tc.quote, tc.want)
			}
		})
	}
}
