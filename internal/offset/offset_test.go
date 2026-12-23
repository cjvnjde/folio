package offset

import "testing"

func TestUTF16(t *testing.T) {
	for text, want := range map[string]int{"": 0, "plain\r\n": 7, "Zoë": 3, "日本": 2, "a🌱b": 4, "👩‍🚀": 5} {
		if got := UTF16(text); got != want {
			t.Errorf("%q is %d units long, want %d", text, got, want)
		}
	}
}
