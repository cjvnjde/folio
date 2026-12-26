package tools

import (
	"bytes"
	"encoding/base64"
	"testing"
)

func TestBlockEnd(t *testing.T) {
	for _, c := range []struct {
		text string
		at   int
		want string // the text up to the end
	}{
		{"Hello world\r\nSecond line\r\n\r\nNext", 5, "Hello world\r\nSecond line"},
		{"One", 1, "One"},
		{"One\n", 3, "One"},
		{"# Title\nText\n\nMore", 3, "# Title"},
		{"#tag first\nText\n\nMore", 3, "#tag first\nText"},
		{"| a |\n| - |\n| 1 |\n\nAfter", 2, "| a |\n| - |\n| 1 |"},
		{"- a\n- b\n", 1, "- a\n- b"},
		{"One\n   \nTwo", 0, "One"},
		{"```sh\nmake a\n\nmake b\n```\n\nDone", 9, "```sh\nmake a\n\nmake b\n```"},
		{"~~~\n```\n\nb\n~~~~\nDone", 5, "~~~\n```\n\nb\n~~~~"},
		{"```\na\n```\n\nOne\n\nTwo", 12, "```\na\n```\n\nOne"},
		{"```\na\n\nb\n", 4, "```\na\n\nb"},
	} {
		if got := c.text[:blockEnd(c.text, c.at)]; got != c.want {
			t.Errorf("blockEnd(%q, %d) ends after %q, want %q", c.text, c.at, got, c.want)
		}
	}
}

func TestTopOfANote(t *testing.T) {
	for text, want := range map[string]string{
		"":                                     "PICTURE",
		"One\n\nTwo":                           "PICTURE\n\nOne\n\nTwo",
		"\n# Title\nOne":                       "\n# Title\n\nPICTURE\n\nOne",
		"# Title":                              "# Title\n\nPICTURE",
		"#tag\n":                               "PICTURE\n\n#tag\n",
		"---\r\ntags: a\r\n---\r\nOne\r\n":     "---\r\ntags: a\r\n---\r\n\r\nPICTURE\r\n\r\nOne\r\n",
		"---\ntags: a\n---\n\n## Title\n\nOne": "---\ntags: a\n---\n\n## Title\n\nPICTURE\n\nOne",
	} {
		at := top(text)
		if got := text[:at] + paragraph(text, at, "PICTURE") + text[at:]; got != want {
			t.Errorf("%q became %q", text, got)
		}
	}
}

func TestPartOfATextEndsWithWholeCharactersAndLineBreaks(t *testing.T) {
	for text, want := range map[string]string{
		"line\r":        "line",
		"line\r\n":      "line\r\n",
		"caf\xc3":       "caf",
		"snow \xe2\x98": "snow ",
		"all of it":     "all of it",
	} {
		if got := wholeText(text); got != want {
			t.Errorf("wholeText(%q) = %q, want %q", text, got, want)
		}
	}
}

// The picture is not made here, so that nothing else brings the decoder along.
func TestPreviewReadsPNG(t *testing.T) {
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Preview(bytes.NewReader(png)); err != nil {
		t.Error(err)
	}
}
