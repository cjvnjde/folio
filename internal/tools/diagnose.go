package tools

import (
	"maps"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"folio/internal/links"
	"folio/internal/offset"
)

const (
	maxMatchHints         = 5
	maxContextBytes       = 120
	maxClosestBytes       = 300
	maxDiagnoseBytes      = 512 << 10
	maxQueryDiagnoseBytes = 16 << 10
	maxQueryDiagnoseLines = 30
	minClosestScore       = 0.45
)

// matchHint describes one occurrence of a repeated quote inside editable text.
type matchHint struct {
	Line    int    `json:"line"`
	From    int    `json:"from"`
	Context string `json:"context"`
}

// closestHint describes the nearest matching snippet when a quote is not found.
type closestHint struct {
	Line      int    `json:"line"`
	From      int    `json:"from"`
	Text      string `json:"text"`
	Truncated bool   `json:"truncated,omitempty"`
}

// matchHints returns up to maxMatchHints occurrences of target inside spans,
// along with the total number of occurrences.
func matchHints(text string, spans []Span, target string) ([]matchHint, int) {
	if target == "" {
		return nil, 0
	}
	ordered := slices.Clone(spans)
	slices.SortFunc(ordered, func(a, b Span) int {
		if a.From != b.From {
			return a.From - b.From
		}
		return a.To - b.To
	})
	var hints []matchHint
	total := 0
	prevByte, prevUTF16, prevLine := 0, 0, 1
	for _, s := range ordered {
		part := text[s.From:s.To]
		rel := 0
		for rel <= len(part)-len(target) {
			at := strings.Index(part[rel:], target)
			if at < 0 {
				break
			}
			matchRel := rel + at
			abs := s.From + matchRel
			total++
			if len(hints) < maxMatchHints {
				if abs < prevByte {
					prevByte, prevUTF16, prevLine = 0, 0, 1
				}
				delta := text[prevByte:abs]
				prevLine += strings.Count(delta, "\n")
				prevUTF16 += offset.UTF16(delta)
				prevByte = abs
				hints = append(hints, matchHint{
					Line:    prevLine,
					From:    prevUTF16,
					Context: lineContext(text, s, abs, min(s.To, abs+len(target))),
				})
				// Step by 1 rune so overlapping short matches (e.g. "aa" in "aaa")
				// are still seen as distinct positions.
				_, step := utf8.DecodeRuneInString(part[matchRel:])
				rel = matchRel + max(1, step)
			} else {
				// Fast count for the rest of this span once we have enough examples.
				total += strings.Count(part[matchRel+len(target):], target)
				break
			}
		}
	}
	return hints, total
}

// lineContext extracts the single line containing matchStart, strictly clamped
// to span s and bounded to maxContextBytes around the match.
func lineContext(text string, s Span, matchStart, matchEnd int) string {
	lineStart := s.From
	if nl := strings.LastIndexByte(text[s.From:matchStart], '\n'); nl >= 0 {
		lineStart = s.From + nl + 1
	}
	lineEnd := s.To
	if nl := strings.IndexByte(text[matchStart:s.To], '\n'); nl >= 0 {
		lineEnd = matchStart + nl
	}
	line := strings.TrimSuffix(text[lineStart:lineEnd], "\r")
	if len(line) <= maxContextBytes {
		return line
	}
	relStart := matchStart - lineStart
	relEnd := min(len(line), matchEnd-lineStart)
	half := max(16, (maxContextBytes-(relEnd-relStart))/2)
	from := max(0, relStart-half)
	to := min(len(line), max(relEnd+half, from+maxContextBytes))
	if to-from > maxContextBytes {
		to = from + maxContextBytes
	}
	for from < len(line) && !offset.Boundary(line, from) {
		from++
	}
	for to > from && !offset.Boundary(line, to) {
		to--
	}
	var b strings.Builder
	if from > 0 {
		b.WriteString("…")
	}
	b.WriteString(line[from:to])
	if to < len(line) {
		b.WriteString("…")
	}
	return b.String()
}

// editableLine is one line inside an editable span, strictly bounded by that span.
type editableLine struct {
	start, bodyEnd int
	spanIdx        int
	norm           string
}

// normLine collapses horizontal whitespace and normalizes accents, marks, and case
// for closest-match comparison.
func normLine(s string) string {
	s = strings.Map(func(r rune) rune {
		r = plainMark(r)
		if unicode.IsSpace(r) {
			return ' '
		}
		return unicode.ToLower(r)
	}, links.Form(s))
	return strings.Join(strings.Fields(s), " ")
}

// closestSnippet finds the closest matching region to query inside editable spans.
func closestSnippet(text string, spans []Span, query string) (*closestHint, bool) {
	if query == "" || len(query) > maxQueryDiagnoseBytes {
		return nil, false
	}
	totalEditable := 0
	for _, s := range spans {
		totalEditable += s.To - s.From
	}
	if totalEditable == 0 || totalEditable > maxDiagnoseBytes {
		return nil, false
	}

	// Build normalized non-empty lines of the query.
	rawQLines := strings.Split(strings.ReplaceAll(strings.ReplaceAll(query, "\r\n", "\n"), "\r", "\n"), "\n")
	var qNonEmpty []string
	for _, l := range rawQLines {
		if n := normLine(l); n != "" {
			qNonEmpty = append(qNonEmpty, n)
			if len(qNonEmpty) == maxQueryDiagnoseLines {
				break
			}
		}
	}
	if len(qNonEmpty) == 0 {
		return nil, false
	}

	// Collect lines strictly within editable spans.
	var lines []editableLine
	for si, s := range spans {
		part := text[s.From:s.To]
		at := s.From
		for raw := range strings.Lines(part) {
			body := strings.TrimRight(raw, "\r\n")
			lines = append(lines, editableLine{
				start:   at,
				bodyEnd: at + len(body),
				spanIdx: si,
				norm:    normLine(body),
			})
			at += len(raw)
		}
	}
	if len(lines) == 0 {
		return nil, false
	}

	// Phase 1: Exact normalized-whitespace match (catches indentation, spacing, case, smart quotes).
	if from, to, ok := findNormalizedMatch(text, lines, qNonEmpty); ok {
		return makeClosestHint(text, from, to), true
	}

	// Phase 2: Fast trigram similarity search.
	joinedQ := strings.Join(qNonEmpty, "\n")
	if utf8.RuneCountInString(joinedQ) < 3 {
		return nil, false
	}
	if len(qNonEmpty) == 1 {
		if from, to, ok := bestSingleLineMatch(text, lines, qNonEmpty[0]); ok {
			return makeClosestHint(text, from, to), true
		}
		return nil, false
	}
	if from, to, ok := bestMultiLineMatch(lines, qNonEmpty, joinedQ); ok {
		return makeClosestHint(text, from, to), true
	}
	return nil, false
}

func makeClosestHint(text string, from, to int) *closestHint {
	for from < to && !offset.Boundary(text, from) {
		from++
	}
	for to > from && !offset.Boundary(text, to) {
		to--
	}
	snippet := text[from:to]
	truncated := false
	if len(snippet) > maxClosestBytes {
		snippet = offset.Left(snippet, maxClosestBytes)
		truncated = true
	}
	return &closestHint{
		Line:      1 + strings.Count(text[:from], "\n"),
		From:      offset.UTF16(text[:from]),
		Text:      snippet,
		Truncated: truncated,
	}
}

// findNormalizedMatch looks for lines matching qNonEmpty after whitespace/case/mark normalization.
func findNormalizedMatch(text string, lines []editableLine, qNonEmpty []string) (int, int, bool) {
	if len(qNonEmpty) == 1 {
		want := qNonEmpty[0]
		for _, l := range lines {
			if l.norm == want {
				return l.start, l.bodyEnd, true
			}
		}
		for _, l := range lines {
			if idx := strings.Index(l.norm, want); idx >= 0 {
				if l.bodyEnd-l.start <= maxClosestBytes {
					return l.start, l.bodyEnd, true
				}
				return narrowInLine(text, l.start, l.bodyEnd, want)
			}
		}
		return 0, 0, false
	}
	// Multi-line: find contiguous non-empty lines matching qNonEmpty in the same span.
	for i := range lines {
		if lines[i].norm != qNonEmpty[0] {
			continue
		}
		matched := 1
		last := i
		spanIdx := lines[i].spanIdx
		maxLook := min(len(lines), i+len(qNonEmpty)*2+4)
		for j := i + 1; j < maxLook && matched < len(qNonEmpty); j++ {
			if lines[j].spanIdx != spanIdx {
				break
			}
			if lines[j].norm == "" {
				continue
			}
			if lines[j].norm != qNonEmpty[matched] {
				break
			}
			matched++
			last = j
		}
		if matched == len(qNonEmpty) {
			return lines[i].start, lines[last].bodyEnd, true
		}
	}
	return 0, 0, false
}

// trigrams returns the set of 3-rune substrings of s.
func trigrams(s string) map[string]struct{} {
	runes := []rune(s)
	if len(runes) < 3 {
		return nil
	}
	out := make(map[string]struct{}, len(runes)-2)
	for i := 0; i+3 <= len(runes); i++ {
		out[string(runes[i:i+3])] = struct{}{}
	}
	return out
}

func trigramOverlap(a, b map[string]struct{}) int {
	if len(a) > len(b) {
		a, b = b, a
	}
	n := 0
	for g := range a {
		if _, ok := b[g]; ok {
			n++
		}
	}
	return n
}

func diceScore(a, b map[string]struct{}) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	shared := trigramOverlap(a, b)
	return float64(2*shared) / float64(len(a)+len(b))
}

func bestSingleLineMatch(text string, lines []editableLine, want string) (int, int, bool) {
	qGrams := trigrams(want)
	if len(qGrams) == 0 {
		return 0, 0, false
	}
	bestScore := 0.0
	bestFrom, bestTo := 0, 0
	for _, l := range lines {
		if l.norm == "" {
			continue
		}
		lGrams := trigrams(l.norm)
		if len(lGrams) == 0 {
			continue
		}
		shared := trigramOverlap(qGrams, lGrams)
		if shared == 0 {
			continue
		}
		score := float64(2*shared) / float64(len(qGrams)+len(lGrams))
		from, to := l.start, l.bodyEnd
		// Long Markdown paragraphs are a single line: check containment and narrow
		// down to the best-matching window inside the paragraph.
		if len(l.norm) > len(want)*2+40 {
			containment := float64(shared) / float64(len(qGrams))
			if containment >= max(minClosestScore, bestScore) {
				wf, wt, ws := bestWindowInLine(text, l.start, l.bodyEnd, want, qGrams)
				if ws > score {
					score, from, to = ws, wf, wt
				}
			}
		}
		if score > bestScore {
			bestScore, bestFrom, bestTo = score, from, to
		}
	}
	return bestFrom, bestTo, bestScore >= minClosestScore
}

// narrowInLine finds an approximate window around want inside a long line.
func narrowInLine(text string, start, end int, want string) (int, int, bool) {
	qGrams := trigrams(want)
	if len(qGrams) == 0 {
		return start, min(end, start+maxClosestBytes), true
	}
	from, to, _ := bestWindowInLine(text, start, end, want, qGrams)
	return from, to, true
}

// bestWindowInLine slides a rune window over a long line to locate the best-matching
// excerpt in original bytes.
func bestWindowInLine(text string, start, end int, want string, qGrams map[string]struct{}) (int, int, float64) {
	line := text[start:end]
	runes := []rune(line)
	// Map rune indices to byte offsets within line.
	offsets := make([]int, len(runes)+1)
	b := 0
	for i, r := range runes {
		offsets[i] = b
		b += utf8.RuneLen(r)
	}
	offsets[len(runes)] = b

	winRunes := min(len(runes), max(utf8.RuneCountInString(want)+24, 40))
	if winRunes > maxClosestBytes {
		winRunes = maxClosestBytes
	}
	step := max(4, utf8.RuneCountInString(want)/6)
	bestScore := 0.0
	bestStart, bestEnd := 0, min(len(runes), winRunes)
	for i := 0; i < len(runes); i += step {
		j := min(len(runes), i+winRunes)
		seg := normLine(line[offsets[i]:offsets[j]])
		score := diceScore(qGrams, trigrams(seg))
		if score > bestScore {
			bestScore, bestStart, bestEnd = score, i, j
		}
		if j == len(runes) {
			break
		}
	}
	// Expand slightly to whole words when room allows.
	for bestStart > 0 && !unicode.IsSpace(runes[bestStart-1]) && offsets[bestEnd]-offsets[bestStart] < maxClosestBytes-16 {
		bestStart--
	}
	for bestEnd < len(runes) && !unicode.IsSpace(runes[bestEnd]) && offsets[bestEnd]-offsets[bestStart] < maxClosestBytes-16 {
		bestEnd++
	}
	return start + offsets[bestStart], start + offsets[bestEnd], bestScore
}

func bestMultiLineMatch(lines []editableLine, qNonEmpty []string, joinedQ string) (int, int, bool) {
	qGrams := trigrams(joinedQ)
	if len(qGrams) == 0 {
		return 0, 0, false
	}
	// Precompute per-line trigrams and find candidate anchor lines that overlap query trigrams.
	lineGrams := make([]map[string]struct{}, len(lines))
	type candidate struct{ start, end int }
	seen := map[candidate]bool{}
	var candidates []candidate
	wantLines := len(qNonEmpty)
	for i, l := range lines {
		if l.norm == "" {
			continue
		}
		lg := trigrams(l.norm)
		lineGrams[i] = lg
		if trigramOverlap(lg, qGrams) == 0 {
			continue
		}
		// Generate candidate windows containing line i.
		lo := max(0, i-wantLines)
		for s := lo; s <= i; s++ {
			if lines[s].spanIdx != l.spanIdx || lines[s].norm == "" {
				continue
			}
			for _, extra := range []int{0, 1, 2} {
				e := s
				nonEmpty := 0
				for e < len(lines) && lines[e].spanIdx == l.spanIdx && nonEmpty < wantLines+extra {
					if lines[e].norm != "" {
						nonEmpty++
					}
					if nonEmpty == wantLines+extra {
						break
					}
					e++
				}
				if e >= len(lines) || lines[e].spanIdx != l.spanIdx {
					e = min(len(lines)-1, e-1)
				}
				if e < s || lines[e].spanIdx != l.spanIdx {
					continue
				}
				c := candidate{s, e}
				if !seen[c] {
					seen[c] = true
					candidates = append(candidates, c)
				}
			}
		}
	}

	bestScore := 0.0
	bestFrom, bestTo := 0, 0
	for _, c := range candidates {
		merged := map[string]struct{}{}
		for i := c.start; i <= c.end; i++ {
			maps.Copy(merged, lineGrams[i])
		}
		score := diceScore(qGrams, merged)
		if score > bestScore {
			bestScore = score
			bestFrom, bestTo = lines[c.start].start, lines[c.end].bodyEnd
		}
	}
	return bestFrom, bestTo, bestScore >= minClosestScore
}

// mergeDetails returns a copy of base with extra fields added without mutating base.
func mergeDetails(base, extra Fields) Fields {
	out := make(Fields, len(base)+len(extra))
	maps.Copy(out, base)
	maps.Copy(out, extra)
	return out
}
