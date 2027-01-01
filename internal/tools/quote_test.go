package tools

import "testing"

func TestSaysLine(t *testing.T) {
	const text = "\nFirst line here.\n\nSecond line,\ncontinues on fifth.\n"
	for _, tc := range []struct {
		quote string
		want  int
	}{
		{"First line here", 2},
		{"Second line, continues on fifth", 4},
		{"Second line … fifth", 4},
		{`Second line,\ncontinues`, 4},
		{"continues on fifth", 5},
		{"missing words", 0},
		{"...", 0},
	} {
		if got := SaysLine(text, tc.quote); got != tc.want {
			t.Errorf("SaysLine(%q) = %d, want %d", tc.quote, got, tc.want)
		}
	}
	if got := SaysLine("", "anything"); got != 0 {
		t.Errorf("SaysLine empty = %d, want 0", got)
	}
}
