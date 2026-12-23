package ai

import "unicode/utf8"

// boundary tells whether a text may be cut here: not inside a character, and
// not inside a CRLF.
func boundary(s string, at int) bool {
	return at == 0 || at == len(s) || (at > 0 && at < len(s) && utf8.RuneStart(s[at]) && !(s[at-1] == '\r' && s[at] == '\n'))
}

// left returns up to n bytes from the start of a text.
func left(s string, n int) string {
	n = min(len(s), n)
	for !boundary(s, n) {
		n--
	}
	return s[:n]
}

// right returns up to n bytes from the end of a text.
func right(s string, n int) string {
	at := max(0, len(s)-n)
	for !boundary(s, at) {
		at++
	}
	return s[at:]
}
