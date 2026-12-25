package offset

import "unicode/utf8"

// Boundary tells whether a text may be cut here: not inside a character, and
// not inside a CRLF.
func Boundary(s string, at int) bool {
	return at == 0 || at == len(s) || (at > 0 && at < len(s) && utf8.RuneStart(s[at]) && !(s[at-1] == '\r' && s[at] == '\n'))
}

// Left returns up to n bytes from the start of a text, and nothing for an n
// below zero.
func Left(s string, n int) string {
	n = max(0, min(len(s), n))
	for !Boundary(s, n) {
		n--
	}
	return s[:n]
}

// Right returns up to n bytes from the end of a text, and nothing for an n
// below zero.
func Right(s string, n int) string {
	at := min(len(s), max(0, len(s)-n))
	for !Boundary(s, at) {
		at++
	}
	return s[at:]
}
