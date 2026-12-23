// Package offset counts text as the browser does. Every position in the API is
// an offset in UTF-16 code units, and every position in Go one in bytes.
package offset

import (
	"unicode/utf16"
	"unicode/utf8"
)

// UTF16 returns the length of a text in UTF-16 code units.
func UTF16(text string) int {
	n := utf8.RuneCountInString(text)
	if n == len(text) {
		return n // only ASCII
	}
	n = 0
	for _, r := range text {
		n += utf16.RuneLen(r)
	}
	return n
}

// Bytes turns an offset in UTF-16 code units into one in bytes. It is false
// outside the text or inside a character.
func Bytes(text string, units int) (int, bool) {
	at := 0
	for i, r := range text {
		if at >= units {
			return i, at == units
		}
		at += utf16.RuneLen(r)
	}
	return len(text), at == units
}
