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
	} {
		if got := c.text[:blockEnd(c.text, c.at)]; got != c.want {
			t.Errorf("blockEnd(%q, %d) ends after %q, want %q", c.text, c.at, got, c.want)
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
