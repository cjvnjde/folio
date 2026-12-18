package ai

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const regionBytes = 6144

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

type section struct {
	start, end int
	heading    string
	score      int
}

// Split on ATX headings outside fences, then prefer paragraph/line/word
// boundaries inside oversized sections. Every source byte appears once.
func sections(text string, size int) []section {
	var parts []section
	start := 0
	heading := ""
	finish := func(end int) {
		for start < end {
			next := end
			if next-start > size {
				piece := left(text[start:end], size)
				for _, sep := range []string{"\n\n", "\r\n\r\n", "\n", " "} {
					if i := strings.LastIndex(piece, sep); i >= size/2 {
						piece = piece[:i+len(sep)]
						break
					}
				}
				next = start + len(piece)
			}
			parts = append(parts, section{start: start, end: next, heading: heading})
			start = next
		}
	}
	var fence string
	pos := 0
	for raw := range strings.SplitAfterSeq(text, "\n") {
		line := strings.TrimLeft(raw, " ")
		if len(raw)-len(line) <= 3 {
			switch {
			case fence != "":
				if strings.HasPrefix(line, fence) && strings.TrimSpace(strings.TrimLeft(line, fence[:1])) == "" {
					fence = ""
				}
			case strings.HasPrefix(line, "```"), strings.HasPrefix(line, "~~~"):
				fence = line[:len(line)-len(strings.TrimLeft(line, line[:1]))]
			case strings.HasPrefix(line, "#"):
				title := strings.TrimLeft(line, "#")
				if len(line)-len(title) <= 6 && len(title) > 0 && (title[0] == ' ' || title[0] == '\t') {
					// Group tiny adjacent headings to bound allocations even on
					// pathological input; the full heading remains in the text.
					if pos-start >= 256 {
						finish(pos)
					}
					if start == pos || heading == "" {
						heading = left(strings.TrimSpace(title), 120)
					}
				}
			}
		}
		pos += len(raw)
	}
	finish(len(text))
	return parts
}

func editPlan(text string) []section {
	if len(text) <= regionBytes {
		return []section{{end: len(text)}}
	}
	parts := sections(text, regionBytes)
	// Pack neighboring small sections without crossing a budget boundary.
	plan := parts[:0]
	for _, part := range parts {
		if n := len(plan); n > 0 && part.end-plan[n-1].start <= regionBytes {
			plan[n-1].end = part.end
		} else {
			plan = append(plan, part)
		}
	}
	return plan
}

func words(text string) func(func(string) bool) {
	return strings.FieldsFuncSeq(text, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
}

type fragment struct {
	File    string `json:"file"`
	Heading string `json:"heading,omitempty"`
	Text    string `json:"text"`
}

// Retrieve complete excerpts, in source order, with a strong preference for
// heading matches. A long note must not degenerate to a silent prefix cut.
func retrieve(name, text, query string, budget int) ([]fragment, bool) {
	if len(text) <= budget {
		return []fragment{{File: name, Text: text}}, false
	}
	terms := make(map[string]bool)
	for w := range words(query) {
		terms[strings.ToLower(w)] = true
	}
	parts := sections(text, min(4096, budget))
	for i, p := range parts {
		for w := range words(p.heading) {
			if terms[strings.ToLower(w)] {
				parts[i].score += 12
			}
		}
		for w := range words(text[p.start:p.end]) {
			if terms[strings.ToLower(w)] {
				parts[i].score++
			}
		}
	}
	slices.SortStableFunc(parts, func(a, b section) int { return b.score - a.score })
	selected := parts[:0]
	for _, p := range parts {
		if n := p.end - p.start; n <= budget {
			budget -= n
			selected = append(selected, p)
		}
	}
	slices.SortFunc(selected, func(a, b section) int { return a.start - b.start })
	out := make([]fragment, 0, len(selected))
	for _, p := range selected {
		out = append(out, fragment{File: name, Heading: p.heading, Text: text[p.start:p.end]})
	}
	return out, true
}
