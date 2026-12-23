package ai

import (
	"unicode/utf16"
	"unicode/utf8"
)

// Offsets exposed to the editor count UTF-16 code units in the exact source,
// including both bytes of a CRLF. Internal slices always use UTF-8 boundaries.
func units(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

func boundary(s string, at int) bool {
	return at == 0 || at == len(s) || (at > 0 && at < len(s) && utf8.RuneStart(s[at]) && !(s[at-1] == '\r' && s[at] == '\n'))
}

func left(s string, n int) string {
	n = min(len(s), n)
	for !boundary(s, n) {
		n--
	}
	return s[:n]
}

func right(s string, n int) string {
	at := max(0, len(s)-n)
	for !boundary(s, at) {
		at++
	}
	return s[at:]
}
