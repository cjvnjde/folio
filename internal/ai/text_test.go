package ai

import "testing"

func TestCutsKeepCharactersWhole(t *testing.T) {
	const text = "я🌱\r\nb"
	for n, want := range []struct{ left, right string }{
		{"", ""}, {"", "b"}, {"я", "b"}, {"я", "\r\nb"}, {"я", "\r\nb"}, {"я", "\r\nb"},
		{"я🌱", "\r\nb"}, {"я🌱", "🌱\r\nb"}, {"я🌱\r\n", "🌱\r\nb"}, {text, text}, {text, text},
	} {
		if got := left(text, n); got != want.left {
			t.Errorf("left %d: %q, want %q", n, got, want.left)
		}
		if got := right(text, n); got != want.right {
			t.Errorf("right %d: %q, want %q", n, got, want.right)
		}
	}
}
