package templates

import "testing"

func TestInstructionsOfANote(t *testing.T) {
	for name, tc := range map[string]struct {
		text, want string
		broken     bool
	}{
		"no properties":        {text: "instructions: not a property\n"},
		"other properties":     {text: "---\nstatus: open\n---\nText\n"},
		"a line":               {text: "---\ninstructions: Write in German.\nstatus: open\n---\nText\n", want: "Write in German."},
		"quoted, with a colon": {text: "---\ninstructions: \"Tone: formal\"\n---\n", want: "Tone: formal"},
		"several lines":        {text: "---\ninstructions: |\n  Write in German.\n\n  Never: more than a page.\ntags: [a]\n---\n", want: "Write in German.\n\nNever: more than a page."},
		"Windows lines":        {text: "\uFEFF---\r\ninstructions: |\r\n  One.\r\n  Two.\r\n---\r\nText", want: "One.\nTwo."},
		"a list":               {text: "---\ninstructions:\n  - Write in German.\n  - 5\n  - No tables.\n---\n", want: "- Write in German.\n- No tables."},
		"beside a blank":       {text: "---\ninstructions: Short.\nwhere: {{Where to?}}\n---\n", want: "Short."},
		"a flag":               {text: "---\ninstructions: true\n---\n"},
		"empty":                {text: "---\ninstructions:\n---\n"},
		"inside of another":    {text: "---\nother:\n  instructions: No.\n---\n"},
		"broken":               {text: "---\ninstructions: Tone: formal\n---\n", broken: true},
		"broken without it":    {text: "---\ntitle: Tone: formal\n---\n"},
	} {
		if got, ok := Instructions(tc.text); got != tc.want || ok == tc.broken {
			t.Errorf("%s: %q, %v", name, got, ok)
		}
	}
}
