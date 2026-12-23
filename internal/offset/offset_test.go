package offset

import "testing"

func TestUTF16(t *testing.T) {
	for text, want := range map[string]int{"": 0, "plain\r\n": 7, "Zoë": 3, "日本": 2, "a🌱b": 4, "👩‍🚀": 5} {
		if got := UTF16(text); got != want {
			t.Errorf("%q is %d units long, want %d", text, got, want)
		}
	}
}

func TestBytes(t *testing.T) {
	const text = "a🌱é"
	for units, want := range map[int]int{0: 0, 1: 1, 3: 5, 4: 7} {
		if got, ok := Bytes(text, units); !ok || got != want {
			t.Errorf("%d: got %d, want %d", units, got, want)
		}
	}
	for _, units := range []int{-1, 2, 5} {
		if at, ok := Bytes(text, units); ok {
			t.Errorf("%d: got %d", units, at)
		}
	}
}
