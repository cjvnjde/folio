package merge

import "testing"

func TestNewLinesGoBesideThoseOfSomebodyElse(t *testing.T) {
	for _, c := range []struct{ base, current, incoming, want string }{
		{"One.", "One.\n\n# Sea\n\nBlue.", "One.\n\n# Desert\n\nDry.", "One.\n\n# Sea\n\nBlue.\n\n# Desert\n\nDry."},
		{"One.\n", "One.\n\nSea.", "One.\n\nDesert.", "One.\n\nSea.\n\nDesert."},
		{"One.\n\n", "One.\n\nSea.\n", "One.\n\nDesert.\n", "One.\n\nSea.\n\nDesert.\n"},
		{"", "Sea.", "Desert.", "Sea.\n\nDesert."},
		{"- a\n- z", "- a\n- b\n- z", "- a\n- c\n- z", "- a\n- b\n- c\n- z"},
		{"One.\r\nTwo.", "One.\r\nSea.\r\nTwo.", "One.\r\nDesert.\r\nTwo.", "One.\r\nSea.\r\nDesert.\r\nTwo."},
		// The owner writes in that line.
		{"One.", "One. And so on", "One.\n\nDesert.", "One. And so on\n\nDesert."},
		// Both made the same change, and one of them something else besides.
		{"One two", "One, two", "One, two", "One, two"},
		{"One.", "One.\n\nSea.", "One.\n\nSea.", "One.\n\nSea."},
		{"One.", "One.\n\nSea.\n\nDesert.", "One.\n\nDesert.", "One.\n\nSea.\n\nDesert."},
		// Changes of other places go along. Here the new lines are part of one.
		{"One.\n\nTwo.", "Uno.\n\nTwo.\n\nSea.", "One.\n\nDos.\n\nDesert.", "Uno.\n\nDos.\n\nDesert.\n\nSea."},
	} {
		base, text := Beside(c.base, c.current, c.incoming)
		got, _, _ := Combine(base, c.current, text, State{}, stamp(12, "a"), stamp(11, "b"))
		if got != c.want {
			t.Errorf("%q and %q: got %q, want %q", c.current, c.incoming, got, c.want)
		}
	}
}
