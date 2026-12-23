package vault

import (
	"context"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"folio/internal/offset"
)

// Myers' bit-vector distance for substrings. Read backwards so a match gives
// the start of the passage directly, even with inserted or missing letters.
type fuzzyPattern struct {
	masks map[rune]uint64
	size  int
	limit int
}

func compileFuzzy(query string) fuzzyPattern {
	n := utf8.RuneCountInString(query)
	if n < 4 || n > 64 {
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

// SearchContext finds the notes with the query in their text, exact matches
// first, then those with a few letters missing, added or different. It stops
// without a result when the context ends.
func (s *Store) SearchContext(ctx context.Context, query, folder string) []Hit {
	out := []Hit{}
	query = strings.TrimSpace(query)
	folder = strings.TrimSuffix(folder, "/")
	if query == "" || len(query) > 4096 {
		return out
	}
	pattern, err := regexp.Compile("(?i)" + regexp.QuoteMeta(query))
	if err != nil {
		return out
	}
	fuzzy := compileFuzzy(query)
	ascii := strings.IndexFunc(query, func(r rune) bool { return r >= 128 }) < 0
	// Store heads are immutable after publication. Writers don't wait for the scan.
	type candidate struct {
		head   *item
		filter *pairFilter
	}
	s.mu.RLock()
	candidates := make([]candidate, 0, len(s.items))
	var ranked [4][]Hit
	if h := s.items[folder]; h != nil && h.Kind == KindFolder {
		folder = h.Path
	}
	for id, h := range s.items {
		if h.Kind != KindNote || h.Deleted || !nested(h.Path, folder) {
			continue
		}
		candidates = append(candidates, candidate{h, s.index.notes[id].pairs})
	}
	s.mu.RUnlock()
	for _, c := range candidates {
		if ctx.Err() != nil {
			return nil
		}
		h := c.head
		if ascii && !c.filter.possible(query, fuzzy.limit) {
			continue
		}
		loc := pattern.FindStringIndex(h.Text)
		var lo, hi, distance int
		if loc != nil {
			lo, hi = loc[0], loc[1]
		} else {
			lo, distance = fuzzy.find(h.Text)
			if lo < 0 {
				continue
			}
			hi = lo
		}
		from := offset.UTF16(h.Text[:lo])
		for range 55 {
			if lo == 0 {
				break
			}
			_, n := utf8.DecodeLastRuneInString(h.Text[:lo])
			lo -= n
		}
		for range 105 {
			if hi == len(h.Text) {
				break
			}
			_, n := utf8.DecodeRuneInString(h.Text[hi:])
			hi += n
		}
		ranked[distance] = append(ranked[distance], Hit{h.ID, h.Path, strings.TrimSpace(h.Text[lo:hi]), from})
	}
	for _, hits := range ranked {
		sortHits(hits)
		out = append(out, hits...)
	}
	return out
}
