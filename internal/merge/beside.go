package merge

import (
	"slices"
	"strings"
)

// Beside prepares an edit for Combine, which keeps only one of two insertions at the same place. Two
// answers can both write at the end of a note, and the lines of both have to stay. So new lines of
// incoming go after what current has at their place, with as much space before them as they had. It
// returns the base and the text of an edit that does this. Parts of a line, which could be the same
// correction twice, stay as they are. Lines that are there already are not added again. The editor
// does the same, see beside.ts.
func Beside(base, current, incoming string) (newBase, text string) {
	if base == current || base == incoming {
		return base, incoming
	}
	existing := changes(base, current)
	var before, after strings.Builder
	cursor := 0
	for _, c := range changes(base, incoming) {
		before.WriteString(base[cursor:c.From])
		after.WriteString(base[cursor:c.From])
		there := ""
		if i := slices.IndexFunc(existing, func(x change) bool { return c.From == c.To && x.From == c.From && x.To == x.From }); i >= 0 {
			there = existing[i].Text
		}
		if added, ok := besides(base, c, there); ok {
			before.WriteString(there)
			after.WriteString(there + added)
		} else {
			before.WriteString(base[c.From:c.To])
			after.WriteString(c.Text)
		}
		cursor = c.To
	}
	before.WriteString(base[cursor:])
	after.WriteString(base[cursor:])
	return before.String(), after.String()
}

// besides is what has to come after the text that is there, to add the lines of an insertion.
func besides(base string, c change, there string) (string, bool) {
	lines := strings.TrimLeft(c.Text, "\r\n")
	lead := breaksAtEnd(c.Text[:len(c.Text)-len(lines)])
	left, right := base[:c.From], base[c.From:]
	opens := left == "" || endsInBreak(left)
	ends := right == "" || right[0] == '\n' || right[0] == '\r'
	closed := endsInBreak(c.Text)
	switch {
	case there == "", strings.TrimSpace(lines) == "", lead == 0 && !opens, !closed && !ends:
		return "", false
	case strings.Contains(there, strings.TrimSpace(lines)):
		return "", true
	case !ends && !endsInBreak(there):
		return "", false // Somebody writes in that line.
	}
	// The start of a note has no line break, but what comes second there is a paragraph of its own.
	space := lead + 2
	if left != "" {
		space = lead + breaksAtEnd(left)
	}
	newline := "\n"
	if strings.Contains(base+there, "\r\n") {
		newline = "\r\n"
	}
	return strings.Repeat(newline, max(0, space-breaksAtEnd(left+there))) + lines, true
}

func endsInBreak(s string) bool { return strings.HasSuffix(s, "\n") || strings.HasSuffix(s, "\r") }

func breaksAtEnd(s string) (count int) {
	for ; endsInBreak(s); count++ {
		if cut, ok := strings.CutSuffix(s, "\r\n"); ok {
			s = cut
		} else {
			s = s[:len(s)-1]
		}
	}
	return count
}
