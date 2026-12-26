package vault

import (
	"context"
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"folio/internal/links"
	"folio/internal/offset"
)

// The browser searches its own copy with the same rules while the server is
// away, see web/src/sync/wordSearch.ts. Both have to pass the cases in
// web/src/sync/wordSearch.cases.json.

// Myers' bit-vector distance for substrings. Read backwards so a match gives
// the start of the passage directly, even with inserted or missing letters.
type fuzzyPattern struct {
	masks map[rune]uint64
	size  int
	limit int
}

func compileFuzzy(query string) fuzzyPattern {
	n := utf8.RuneCountInString(query)
	if n < 4 || n > 32 {
		return fuzzyPattern{}
	}
	p := fuzzyPattern{make(map[rune]uint64, n), n, min(3, n/3)}
	bit := uint64(1) << (n - 1)
	for _, r := range query {
		p.masks[unicode.ToLower(r)] |= bit
		bit >>= 1
	}
	return p
}

func (p fuzzyPattern) find(text string) (int, int) {
	if p.limit == 0 {
		return -1, 0
	}
	positive, negative := ^uint64(0), uint64(0)
	last := uint64(1) << (p.size - 1)
	score, best, start := p.size, p.limit, -1
	for i := len(text); i > 0; {
		r, width := utf8.DecodeLastRuneInString(text[:i])
		i -= width
		eq := p.masks[unicode.ToLower(r)]
		v := eq | negative
		h := (((eq & positive) + positive) ^ positive) | eq
		plus := negative | ^(h | positive)
		minus := positive & h
		if plus&last != 0 {
			score++
		} else if minus&last != 0 {
			score--
		}
		if score <= best {
			start, best = i, score
		}
		positive = (minus << 1) | ^(v | (plus << 1))
		negative = (plus << 1) & v
	}
	return start, best
}

// A single substitution/deletion/insertion can destroy at most two
// adjacent pairs. Collisions only admit extra candidates to the real matcher.
// Skip filtering non-ASCII notes and queries to preserve Unicode folding.
type pairFilter [32]uint64

func pair(a, b byte) (int, uint64) {
	n := (uint16(a|32)*131 + uint16(b|32)) % 2048
	return int(n >> 6), 1 << (n & 63)
}
func indexPairs(text string) *pairFilter {
	f := new(pairFilter)
	for i := 0; i < len(text); i++ {
		if text[i] >= 128 {
			return nil
		}
		if i > 0 {
			j, m := pair(text[i-1], text[i])
			f[j] |= m
		}
	}
	return f
}
func (f *pairFilter) possible(q string, limit int) bool {
	if f == nil || len(q)-1 <= limit*2 {
		return true
	}
	missing := 0
	for i := 1; i < len(q); i++ {
		j, m := pair(q[i-1], q[i])
		if f[j]&m == 0 {
			missing++
		}
	}
	return missing <= limit*2
}

// searchable is what the index keeps of a text to search it faster. The zero value
// is right for a text that is in its links.Form.
type searchable struct {
	pairs *pairFilter
	form  string // the links.Form of the text, if it is another one
}

func newSearchable(text string) searchable {
	pairs := indexPairs(text)
	if pairs == nil { // Only ASCII has a filter, and just one form.
		if form := links.Form(text); form != text {
			return searchable{form: form}
		}
	}
	return searchable{pairs: pairs}
}

// The words of a query can be anywhere in a note, in any order. They are found in either
// form of their accents, because everything is compared by its links.Form.
type wordSearch struct {
	words []searchWord
	// The words as they were written, and any of them, each in a group of its own.
	phrase, any *regexp.Regexp
}

type searchWord struct {
	exact *regexp.Regexp
	fuzzy fuzzyPattern
	text  string
	ascii bool
}

// Together, the words can have this many letters missing, added or different.
const maxTypos = 3

func compileWords(query string) *wordSearch {
	if len(query) > 4096 || !utf8.ValidString(query) {
		return nil
	}
	fields := strings.Fields(links.Form(query))
	if len(fields) == 0 {
		return nil
	}
	quoted := make([]string, len(fields))
	seen := map[string]bool{}
	var each []string
	q := &wordSearch{}
	for i, text := range fields {
		quoted[i] = regexp.QuoteMeta(text)
		if key := strings.ToLower(text); !seen[key] {
			seen[key] = true
			each = append(each, "("+quoted[i]+")")
			q.words = append(q.words, compileWord(text, quoted[i]))
		}
	}
	q.phrase = regexp.MustCompile("(?i)" + strings.Join(quoted, `[ \t\r\n]+`))
	q.any = regexp.MustCompile("(?i)" + strings.Join(each, "|"))
	return q
}

func compileWord(text, quoted string) searchWord {
	ascii := strings.IndexFunc(text, func(r rune) bool { return r >= utf8.RuneSelf }) < 0
	return searchWord{regexp.MustCompile("(?i)" + quoted), compileFuzzy(text), text, ascii}
}

// match looks for every word in the text of a note or in its name. Rank is 0 if
// the words are there as they were written, 1 if they are there at all, and
// grows with the typos. From is negative if none of them is in the text, and to
// is the end of what is there. Both are places in the text as it is written.
func (q *wordSearch) match(name, text string, known searchable) (rank, from, to int, ok bool) {
	if known.form == "" {
		return q.matchForm(links.Form(name), text, known.pairs)
	}
	if rank, from, to, ok = q.matchForm(links.Form(name), known.form, nil); ok && from >= 0 {
		from, to = links.Written(text, from, to)
	}
	return rank, from, to, ok
}

// matchForm is match for a name and a text in their links.Form. The filter can be nil.
func (q *wordSearch) matchForm(name, text string, filter *pairFilter) (rank, from, to int, ok bool) {
	from = -1
	typos, exact := 0, 0
	for _, w := range q.words {
		// Without a pair of its letters, a word can't be there as it is written.
		if !w.ascii || filter.possible(w.text, 0) {
			if at := w.exact.FindStringIndex(text); at != nil {
				if exact == 0 {
					from, to = at[0], at[1]
				}
				exact++
				continue
			}
		}
		if w.exact.MatchString(name) {
			continue
		}
		at, distance := -1, 0
		if !w.ascii || filter.possible(w.text, w.fuzzy.limit) {
			at, distance = w.fuzzy.find(text)
		}
		if inName, d := w.fuzzy.find(name); inName >= 0 && (at < 0 || d < distance) {
			at, distance = -1, d
		} else if at < 0 {
			return 0, 0, 0, false
		}
		if typos += distance; typos > maxTypos {
			return 0, 0, 0, false
		}
		if from < 0 {
			from, to = at, at
		}
	}
	if typos > 0 {
		rank = 1 + typos
	} else if len(q.words) > 1 {
		if at := q.phrase.FindStringIndex(text); at != nil {
			return 0, at[0], at[1], true
		}
		if !q.phrase.MatchString(name) {
			rank = 1
		}
	}
	if exact > 1 {
		from, to = q.densest(text)
	}
	return rank, from, to, true
}

// densest finds the first place with the most of the words close to each other.
func (q *wordSearch) densest(text string) (from, to int) {
	type place struct{ at, from, to, word int }
	var near []place
	most, at, counted := 0, 0, 0
	for _, m := range q.any.FindAllStringSubmatchIndex(text, 1000) {
		word := 1
		for m[2*word] < 0 {
			word++
		}
		at += offset.UTF16(text[counted:m[0]])
		counted = m[0]
		near = append(near, place{at, m[0], m[1], word})
		for at-near[0].at > 100 {
			near = near[1:]
		}
		words := map[int]bool{}
		for _, p := range near {
			words[p.word] = true
		}
		if len(words) > most {
			most, from, to = len(words), near[0].from, near[0].to
		}
	}
	return from, to
}

// around gives the line with what was found, or the lines if it goes over some. A
// long one is cut between words, at most 55 characters before and 105 after.
func around(text string, from, to int) string {
	before, after := text[:from], text[to:]
	before = before[strings.LastIndexAny(before, "\r\n")+1:]
	if end := strings.IndexAny(after, "\r\n"); end >= 0 {
		after = after[:end]
	}
	start, end := len(before), 0
	for range 55 {
		_, n := utf8.DecodeLastRuneInString(before[:start])
		start -= n
	}
	for range 105 {
		_, n := utf8.DecodeRuneInString(after[end:])
		end += n
	}
	if start > 0 {
		before = before[start:]
		before = "…" + before[strings.IndexByte(before, ' ')+1:]
	}
	if end < len(after) {
		after = after[:end]
		if space := strings.LastIndexByte(after, ' '); space >= 0 {
			after = after[:space]
		}
		after += "…"
	}
	return strings.TrimSpace(before + text[from:to] + after)
}

func noteTitle(p string) string {
	name := path.Base(p)
	if strings.EqualFold(path.Ext(name), ".md") {
		name = name[:len(name)-3]
	}
	return name
}

// SearchContext finds the notes with all words of the query. At least one is in
// the text, and others can be in the title. Notes with the words as they were
// written come first, then those with all of them, then those with a few letters
// missing, added or different. It stops without a result when the context ends.
func (s *Store) SearchContext(ctx context.Context, query, folder string) []Hit {
	out := []Hit{}
	q := compileWords(query)
	if q == nil {
		return out
	}
	ranked := s.search(ctx, q, folder, noteTitle)
	if ctx.Err() != nil {
		return nil
	}
	for _, hits := range ranked {
		out = append(out, hits...)
	}
	return out
}

// search returns the notes with a word in their text, by rank.
func (s *Store) search(ctx context.Context, q *wordSearch, folder string, name func(path string) string) (ranked [2 + maxTypos][]Hit) {
	folder = strings.TrimSuffix(folder, "/")
	// Store heads are immutable after publication. Writers don't wait for the scan.
	type candidate struct {
		head  *item
		known searchable
	}
	s.mu.RLock()
	candidates := make([]candidate, 0, len(s.items))
	if h := s.items[folder]; h != nil && h.Kind == KindFolder {
		folder = h.Path
	}
	for id, h := range s.items {
		if h.Kind != KindNote || h.Deleted || !nested(h.Path, folder) {
			continue
		}
		candidates = append(candidates, candidate{h, s.index.notes[id].search})
	}
	s.mu.RUnlock()
	for _, c := range candidates {
		if ctx.Err() != nil {
			return ranked
		}
		h := c.head
		rank, from, to, ok := q.match(name(h.Path), h.Text, c.known)
		if ok && from >= 0 {
			ranked[rank] = append(ranked[rank], Hit{h.ID, h.Path, around(h.Text, from, to), offset.UTF16(h.Text[:from])})
		}
	}
	for _, hits := range ranked {
		sortHits(hits)
	}
	return ranked
}
