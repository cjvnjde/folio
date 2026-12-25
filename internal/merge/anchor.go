package merge

import (
	"errors"
	"strings"
	"unicode/utf8"

	"folio/internal/offset"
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

// bounds turns a range in UTF-16 units into one in bytes. The rules of what a
// position can be are those of the offset package.
func bounds(text string, from, to int) (int, int, bool) {
	if from < 0 || to < from || !utf8.ValidString(text) {
		return 0, 0, false
	}
	lo, ok := offset.Bytes(text, from)
	if !ok || !offset.Boundary(text, lo) {
		return 0, 0, false
	}
	n, ok := offset.Bytes(text[lo:], to-from)
	return lo, lo + n, ok && offset.Boundary(text, lo+n)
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
		if mapped >= 0 && offset.Boundary(after, mapped) && offset.Boundary(after, mapped+len(quote)) &&
			strings.Count(before, quote) == strings.Count(after, quote) {
			start = offset.UTF16(after[:mapped])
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
		if !offset.Boundary(after, at) || !offset.Boundary(after, right) {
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
	start = offset.UTF16(after[:best])
	return start, start + to - from, true
}

func mapRange(edits []change, lo, hi int, reverse bool) int {
	shift := 0
	for _, c := range edits {
		start, end, width := c.From, c.To, len(c.Text)
		if reverse {
			start = c.From - shift
			end = start + len(c.Text)
			width = c.To - c.From
		}
		if start >= hi {
			break
		}
		if end > lo {
			return -1
		}
		shift += width - (end - start)
	}
	return lo + shift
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
