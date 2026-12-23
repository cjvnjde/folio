// Package textpos measures text the way the editor does.
package textpos

import (
	"unicode/utf16"
	"unicode/utf8"
)

// Units is the length of s in UTF-16 code units. Every offset that the server
// and the browser exchange counts them, in the exact source with both bytes of
// a CRLF, while Go counts bytes.
func Units(s string) int {
	runes := utf8.RuneCountInString(s)
	if runes == len(s) {
		return runes
	}
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}
