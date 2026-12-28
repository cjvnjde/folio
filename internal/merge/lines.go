package merge

import (
	"slices"
	"strings"
)

// LineChange is a place where one text has other lines than another. Line is where it
// begins in the new text, from 1, when all changes above it are made.
type LineChange struct {
	Line int    `json:"line"`
	Old  string `json:"old,omitempty"`
	New  string `json:"new,omitempty"`
}

// Lines are the changes that make b from a, from top to bottom.
func Lines(a, b string) []LineChange {
	var list []LineChange
	diff(tokenize(a, false), tokenize(b, false), func(i, j, k, l int) {
		list = append(list, LineChange{1 + strings.Count(b[:k], "\n"), a[i:j], b[k:l]})
	})
	slices.SortStableFunc(list, func(x, y LineChange) int { return x.Line - y.Line })
	return list
}

// Patch makes changes in a text. It is false when the text is not the one that they are for.
func Patch(text string, list []LineChange) (string, bool) {
	for _, c := range list {
		at := 0
		for range c.Line - 1 {
			next := strings.IndexByte(text[at:], '\n')
			if next < 0 {
				return "", false
			}
			at += next + 1
		}
		rest, ok := strings.CutPrefix(text[at:], c.Old)
		if !ok {
			return "", false
		}
		text = text[:at] + c.New + rest
	}
	return text, true
}
