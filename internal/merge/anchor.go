package merge

import (
	"errors"
	"strings"
	"unicode/utf8"
)

var errRange = errors.New("invalid UTF-16 source range")

// Slice converts editor coordinates against the exact source revision. Both
// halves of CRLF count, but neither CRLF nor a surrogate pair may be split.
func Slice(text string, from, to int) (string, error) {
	lo, hi, ok := bounds(text, from, to)
	if !ok {
		return "", errRange
	}
	return text[lo:hi], nil
}

func boundary(text string, i int) bool {
	return i == 0 || i == len(text) || text[i-1] != '\r' || text[i] != '\n'
}

func bounds(text string, from, to int) (int, int, bool) {
	if from < 0 || to < from || to > len(text) || !utf8.ValidString(text) {
		return 0, 0, false
	}
	lo, hi := -1, 0
	for i, r := range text {
		if hi == from {
			lo = i
		}
		if hi >= to {
			return lo, i, lo >= 0 && hi == to && boundary(text, lo) && boundary(text, i)
		}
		hi++
		if r > 0xffff {
			hi++
		}
	}
	if hi == from {
		lo = len(text)
	}
	return lo, len(text), lo >= 0 && hi == to && boundary(text, lo)
}

func units(s string) int {
	n := 0
	for _, r := range s {
		n++
		if r > 0xffff {
			n++
		}
	}
	return n
}

// Reanchor never treats an approximate match or a changed passage as a safe
// editing target. Approved replacements are attached explicitly by the client.
func Reanchor(before, after string, from, to int, quote, prefix, suffix string) (start, end int, ok bool) {
	lo, hi, valid := bounds(before, from, to)
	if !valid || quote == "" || before[lo:hi] != quote || !utf8.ValidString(after) {
		return 0, 0, false
	}
	if before == after {
		return from, to, true
	}
	// A unique quote has only one possible mapping, including after a move.
	// For repeated passages use the diff, but never let arbitrary alignment
	// break a tie when a copy appeared or disappeared.
	wasRepeated := strings.Contains(before[:hi-1], quote) || strings.Contains(before[lo+1:], quote)
	var edits []change
	if wasRepeated {
		edits = changes(before, after)
		mapped := mapRange(edits, lo, hi, false)
		if mapped >= 0 && boundary(after, mapped) && boundary(after, mapped+len(quote)) &&
			strings.Count(before, quote) == strings.Count(after, quote) {
			start = units(after[:mapped])
			return start, start + to - from, true
		}
	}
	best, score, tied := -1, -1, false
	for i := 0; i <= len(after)-len(quote); {
		at := strings.Index(after[i:], quote)
		if at < 0 {
			break
		}
		at += i
		i = at + 1 // include overlapping occurrences
		right := at + len(quote)
		if !boundary(after, at) || !boundary(after, right) {
			continue
		}
		s := contextScore(after[:at], after[right:], prefix, suffix)
		if s > score {
			best, score, tied = at, s, false
		} else if s == score {
			tied = true
		}
	}
	if best < 0 || tied || wasRepeated && score == 0 {
		return 0, 0, false
	}
	if wasRepeated {
		// A surviving, unchanged copy of a different passage is not a move.
		if old := mapRange(edits, best, best+len(quote), true); old >= 0 && old != lo {
			return 0, 0, false
		}
	}
	start = units(after[:best])
	return start, start + to - from, true
}

func mapRange(edits []change, lo, hi int, reverse bool) int {
	offset := 0
	for _, c := range edits {
		start, end, width := c.From, c.To, len(c.Text)
		if reverse {
			start = c.From - offset
			end = start + len(c.Text)
			width = c.To - c.From
		}
		if start >= hi {
			break
		}
		if end > lo {
			return -1
		}
		offset += width - (end - start)
	}
	return lo + offset
}

func contextScore(left, right, prefix, suffix string) int {
	score := 0
	for len(left) > 0 && len(prefix) > 0 {
		a, n := utf8.DecodeLastRuneInString(left)
		b, m := utf8.DecodeLastRuneInString(prefix)
		if a != b {
			break
		}
		score++
		left, prefix = left[:len(left)-n], prefix[:len(prefix)-m]
	}
	for len(right) > 0 && len(suffix) > 0 {
		a, n := utf8.DecodeRuneInString(right)
		b, m := utf8.DecodeRuneInString(suffix)
		if a != b {
			break
		}
		score++
		right, suffix = right[n:], suffix[m:]
	}
	return score
}
