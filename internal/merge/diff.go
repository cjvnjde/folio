package merge

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/sergi/go-diff/diffmatchpatch"
)

// Diff lines first, then tokenize only the unmatched regions. Keep Markdown
// units (including multiline blocks) intact at both levels.
func changes(a, b string) []change {
	if a == b {
		return nil
	}
	if a == "" || b == "" {
		return []change{{To: len(a), Text: b}}
	}
	var edits []change
	linesA, linesB := tokenize(a, false), tokenize(b, false)
	diff(linesA, linesB, func(i, j, k, l int) {
		if i == j || k == l {
			edits = append(edits, change{From: i, To: j, Text: b[k:l]})
			return
		}
		diff(tokenize(a[i:j], true), tokenize(b[k:l], true), func(p, q, r, s int) {
			from, to := i+p, i+q
			text := b[k+r : k+s]
			if left, right := sharedEdges(a[from:to], text); left > 0 && right > 0 {
				from += left
				to -= right
				text = text[left : len(text)-right]
			}
			edits = append(edits, change{From: from, To: to, Text: text})
		})
	})
	return edits
}

// Two interior corrections can share a word. Only split plain alphabetic
// tokens with intact context on both sides; never split numbers or markup.
func sharedEdges(a, b string) (left, right int) {
	if len(a) < 2 || len(b) < 2 || a[0] != b[0] || a[len(a)-1] != b[len(b)-1] {
		return 0, 0
	}
	for _, s := range []string{a, b} {
		for _, r := range s {
			if !unicode.IsLetter(r) {
				return 0, 0
			}
		}
	}
	for left < min(len(a), len(b)) {
		r, n := utf8.DecodeRuneInString(a[left:])
		s, _ := utf8.DecodeRuneInString(b[left:])
		if r != s {
			break
		}
		left += n
	}
	for left+right < min(len(a), len(b)) {
		r, n := utf8.DecodeLastRuneInString(a[:len(a)-right])
		s, _ := utf8.DecodeLastRuneInString(b[:len(b)-right])
		if r != s {
			break
		}
		right += n
	}
	return left, right
}

// Token offsets always refer to the unmodified input, including CRLF.
type tokens struct {
	text string
	pos  []int
}

func (t tokens) at(i int) string     { return t.text[t.pos[i]:t.pos[i+1]] }
func (t tokens) sub(i, j int) tokens { return tokens{t.text, t.pos[i : j+1]} }

// A line with this many brackets that never close is not Markdown. Looking for
// the end of each one would take forever in a very long line.
const maxUnclosed = 100

func tokenize(s string, words bool) tokens {
	pos := []int{0}
	destination, unclosed := -1, 0
	closed := func(s, open, close string, singleLine bool) int {
		if unclosed == maxUnclosed {
			return 0
		}
		n := delimited(s, open, close, singleLine)
		if n == 0 {
			unclosed++
		}
		return n
	}
	for i := 0; i < len(s); {
		n := 0
		if i == 0 || s[i-1] == '\n' {
			unclosed = 0
			n = block(s[i:])
			if words && n == 0 {
				line := s[i : i+lineLen(s[i:])]
				label := strings.TrimLeft(line, " ")
				if strings.HasPrefix(label, "[") && !strings.HasPrefix(label, "[^") {
					if end := strings.Index(line, "]:"); end > 1 {
						destination = i + end + 2
					}
				}
			}
		}
		if n == 0 {
			if words {
				if i > 0 && s[i-1] == ']' {
					switch s[i] {
					case '(':
						n = closed(s[i:], "(", ")", true)
					case '[':
						n = closed(s[i:], "[", "]", true)
					}
				}
				if n == 0 && i == destination {
					n = referenceDestination(s[i:])
				}
				if n == 0 {
					n = word(s[i:], closed)
				}
			} else {
				n = lineLen(s[i:])
			}
		}
		i += n
		pos = append(pos, i)
	}
	return tokens{s, pos}
}

// Encode distinct tokens as single scalars for Myers. Disable its wall-clock
// deadline: the exact patch must never depend on host speed or scheduling.
func diff(a, b tokens, emit func(int, int, int, int)) {
	i, j := len(a.pos)-1, len(b.pos)-1
	start := 0
	for start < min(i, j) && a.at(start) == b.at(start) {
		start++
	}
	for min(i, j) > start && a.at(i-1) == b.at(j-1) {
		i--
		j--
	}
	if start == i && start == j {
		return
	}
	if start == i || start == j {
		emit(a.pos[start], a.pos[i], b.pos[start], b.pos[j])
		return
	}
	a, b = a.sub(start, i), b.sub(start, j)
	i, j = i-start, j-start
	if i+j > 8192 {
		// Bound worst-case quadratic work on long texts. Split at a token in
		// the middle half of each side that both have exactly once. One that is
		// there more often, like an empty line, would pair two places that have
		// nothing to do with each other, and all between them would count as
		// rewritten.
		const twice = -1
		once := func(t tokens, n int) map[string]int {
			at := make(map[string]int, n)
			for k := range n {
				key := t.at(k)
				if _, seen := at[key]; seen {
					at[key] = twice
				} else {
					at[key] = k
				}
			}
			return at
		}
		inA, inB := once(a, i), once(b, j)
		for h := i / 4; h < i-i/4; h++ {
			key := a.at(h)
			if k, ok := inB[key]; ok && inA[key] == h && k >= j/4 && k < j-j/4 {
				diff(a.sub(0, h), b.sub(0, k), emit)
				diff(a.sub(h+1, i), b.sub(k+1, j), emit)
				return
			}
		}
		emit(a.pos[0], a.pos[i], b.pos[0], b.pos[j])
		return
	}
	ids := make(map[string]rune)
	encode := func(t tokens) []rune {
		r := make([]rune, len(t.pos)-1)
		for i := range r {
			key := t.at(i)
			id := ids[key]
			if id == 0 {
				id = rune(len(ids) + 1)
				ids[key] = id
			}
			r[i] = id
		}
		return r
	}
	dmp := diffmatchpatch.New()
	dmp.DiffTimeout = 0
	x, y, from, to := 0, 0, 0, 0
	flush := func() {
		if from != x || to != y {
			emit(a.pos[from], a.pos[x], b.pos[to], b.pos[y])
		}
	}
	for _, part := range dmp.DiffMainRunes(encode(a), encode(b), false) {
		n := utf8.RuneCountInString(part.Text)
		switch part.Type {
		case diffmatchpatch.DiffDelete:
			x += n
		case diffmatchpatch.DiffInsert:
			y += n
		case diffmatchpatch.DiffEqual:
			flush()
			x, y = x+n, y+n
			from, to = x, y
		}
	}
	flush()
}

func lineLen(s string) int {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return i + 1
	}
	return len(s)
}

func block(s string) int {
	indent := 0
	for indent < min(len(s), 3) && s[indent] == ' ' {
		indent++
	}
	if len(s)-indent < 2 {
		return 0
	}
	rest := s[indent:]
	if strings.HasPrefix(rest, "$$") {
		if n := delimited(rest, "$$", "$$", false); n > 0 {
			if end := indent + n; end == len(s) || s[end] == '\r' || s[end] == '\n' {
				return end + lineLen(s[end:])
			}
		}
	}
	if rest[0] != '`' && rest[0] != '~' {
		return 0
	}
	width := runLen(rest)
	if width < 3 {
		return 0
	}
	for i := lineLen(s); i < len(s); {
		end := i + lineLen(s[i:])
		line := strings.TrimSpace(s[i:end])
		if len(line) >= width && line[0] == rest[0] && runLen(line) == len(line) {
			return end
		}
		i = end
	}
	return len(s) // CommonMark permits an unclosed fence through EOF.
}

func runLen(s string) int {
	n := 1
	for n < len(s) && s[n] == s[0] {
		n++
	}
	return n
}

// In a reference definition the optional quoted title isn't part of the
// destination. A footnote's prose is not a link definition.
func referenceDestination(s string) int {
	i := 0
	for i < len(s) && (s[i] == ' ' || s[i] == '\t') {
		i++
	}
	if i < len(s) && s[i] == '<' {
		if width := delimited(s[i:], "<", ">", true); width > 0 {
			return i + width
		}
	}
	for i < len(s) {
		switch s[i] {
		case ' ', '\t', '\n', '\r':
			return i
		case '\\':
			if i+1 < len(s) && s[i+1] != '\n' {
				i++
			}
		}
		i++
	}
	return i
}

func word(s string, closed func(s, open, close string, singleLine bool) int) int {
	var n int
	switch s[0] {
	case '\r':
		if strings.HasPrefix(s, "\r\n") {
			return 2
		}
	case '\\':
		if len(s) > 1 && strings.ContainsRune("`[]$()!\\", rune(s[1])) {
			return 2
		}
	case '[':
		if strings.HasPrefix(s, "[[") {
			n = closed(s, "[[", "]]", true)
		}
	case '`':
		tag := s[:runLen(s)]
		// A run that opens nothing is one token: each of its marks would look
		// at all the others again.
		if n = closed(s, tag, tag, true); n == 0 {
			return len(tag)
		}
	case '$':
		if strings.HasPrefix(s, "$$") {
			n = closed(s, "$$", "$$", false)
		} else {
			n = closed(s, "$", "$", true)
		}
	}
	if n > 0 {
		return n
	}
	// Keep numbers and words whole: e.g. two replacements of 60% must
	// not take their tens and units digits from different authors.
	for i, r := range s {
		if !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r) ||
			r >= 0x3000 && unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana) {
			if i == 0 {
				_, n := utf8.DecodeRuneInString(s)
				return n
			}
			return i
		}
	}
	return len(s)
}

func delimited(s, open, close string, singleLine bool) int {
	depth := 1
	for i := len(open); i < len(s); i++ {
		switch {
		case singleLine && s[i] == '\n':
			return 0
		case s[i] == '\\':
			i++
		case strings.HasPrefix(s[i:], close):
			depth--
			if depth == 0 {
				return i + len(close)
			}
			i += len(close) - 1
		case open != close && strings.HasPrefix(s[i:], open):
			depth++
			i += len(open) - 1
		}
	}
	return 0
}
