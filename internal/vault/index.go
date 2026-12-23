package vault

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"folio/internal/links"
)

func pathsFor(heads map[string]*item) map[string]string {
	paths := make(map[string]string, len(heads))
	for id, h := range heads {
		if !h.Deleted && h.Kind != KindFolder {
			paths[id] = h.Path
		}
	}
	return paths
}
func (s *Store) reindex() {
	s.paths = pathsFor(s.items)
	s.index = links.NewIndex(s.paths)
	s.filters = make(map[string]*pairFilter)
	s.refs = map[string][]links.Reference{}
	s.inbound = map[string]map[string]bool{}
	s.tags = map[string][]links.Tag{}
	for _, h := range s.items {
		s.indexNote(h)
	}
}
func (s *Store) indexNote(h *item) {
	if h.Kind != KindNote || h.Deleted {
		return
	}
	for _, r := range s.refs[h.ID] {
		delete(s.inbound[r.ID], h.ID)
	}
	s.filters[h.ID] = indexPairs(h.Text)
	rs := s.index.Parse(h.Text, h.Path)
	s.refs[h.ID] = rs
	for _, r := range rs {
		if s.inbound[r.ID] == nil {
			s.inbound[r.ID] = map[string]bool{}
		}
		s.inbound[r.ID][h.ID] = true
	}
	if tags := links.Tags(h.Text); len(tags) > 0 {
		s.tags[h.ID] = tags
	} else {
		delete(s.tags, h.ID)
	}
}

// Tags lists the tags in use by name. Two spellings that differ in case are one tag.
func (s *Store) Tags() []Tag {
	type group struct {
		spellings map[string]int
		notes     []string
	}
	groups := map[string]*group{}
	s.mu.RLock()
	for id := range s.paths {
		for _, t := range s.tags[id] {
			key := strings.ToLower(t.Name)
			g := groups[key]
			if g == nil {
				g = &group{spellings: map[string]int{}}
				groups[key] = g
			}
			g.spellings[t.Name]++
			g.notes = append(g.notes, id)
		}
	}
	s.mu.RUnlock()
	out := make([]Tag, 0, len(groups))
	for _, g := range groups {
		names := slices.SortedFunc(maps.Keys(g.spellings), func(a, b string) int {
			return cmp.Or(cmp.Compare(g.spellings[b], g.spellings[a]), strings.Compare(a, b))
		})
		slices.Sort(g.notes)
		out = append(out, Tag{names[0], g.notes})
	}
	slices.SortFunc(out, func(a, b Tag) int { return cmp.Or(natural(a.Name, b.Name), strings.Compare(a.Name, b.Name)) })
	return out
}

// Tagged finds the first use of a tag, or of one nested below it, in every note.
func (s *Store) Tagged(name string) []Hit {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []Hit{}
	for id, path := range s.paths {
		for _, t := range s.tags[id] {
			if links.HasTag(t.Name, name) {
				out = append(out, Hit{id, path, t.Excerpt, t.From})
				break
			}
		}
	}
	sortHits(out)
	return out
}

// Relocate returns the text of one note as it reads in another, with the same links.
func (s *Store) Relocate(text, from, to string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.index.Relocate(text, from, to)
}
func (s *Store) Links(id string) References {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := References{[]Hit{}, []Hit{}}
	for src := range s.inbound[id] {
		for _, r := range s.refs[src] {
			if r.ID == id {
				out.Inbound = append(out.Inbound, Hit{src, s.paths[src], r.Excerpt, r.From})
			}
		}
	}
	sortHits(out.Inbound)
	for _, r := range s.refs[id] {
		out.Outbound = append(out.Outbound, Hit{r.ID, s.paths[r.ID], r.Excerpt, r.From})
	}
	return out
}
func sortHits(hits []Hit) {
	slices.SortFunc(hits, func(a, b Hit) int {
		return cmp.Or(natural(a.Path, b.Path), strings.Compare(a.Path, b.Path), cmp.Compare(a.From, b.From))
	})
}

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
func (s *Store) Search(query, folder string) []Hit {
	return s.SearchContext(context.Background(), query, folder)
}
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
		candidates = append(candidates, candidate{h, s.filters[id]})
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
		from := 0
		for _, r := range h.Text[:lo] {
			from += utf16.RuneLen(r)
		}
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
func (w *work) rewriteMoves() error {
	affected := map[string]bool{}
	// A newly introduced basename can shadow a previously unique short
	// link even when neither the original destination nor the source moved.
	names := map[string]bool{}
	for id, h := range w.heads {
		old := w.s.items[id]
		if h.Kind != KindFolder && !h.Deleted && (old == nil || old.Deleted || old.Path != h.Path) {
			name := path.Base(h.Path)
			names[name], names[name+".md"], names[strings.TrimSuffix(name, ".md")] = true, true, true
		}
		if old == nil || h.Deleted || old.Path == h.Path {
			continue
		}
		if h.Kind == KindNote {
			affected[id] = true
		}
		for src := range w.s.inbound[id] {
			affected[src] = true
		}
	}
	if len(names) > 0 {
		for id, sources := range w.s.inbound {
			if names[path.Base(w.s.paths[id])] {
				for src := range sources {
					affected[src] = true
				}
			}
		}
	}
	if len(affected) == 0 {
		return nil
	}
	after := links.NewIndex(pathsFor(w.heads))
	for id := range affected {
		h := w.heads[id]
		if h == nil || h.Deleted {
			continue
		}
		text := w.s.index.Rewrite(h.Text, w.s.items[id].Path, h.Path, after)
		if text != h.Text {
			h = w.touch(id)
			if err := w.combine(h, h.Text, text); err != nil {
				return err
			}
		}
	}
	return nil
}

// Reconstruct what an offline editor could resolve, without retaining a full
// copy of the path manifest at every revision. Preserve current paths too for
// files added since that base, particularly just-uploaded attachments.
func (w *work) repairOffline(h *item, base, incoming string) (string, string, error) {
	if !strings.ContainsAny(incoming, "[!") && !strings.ContainsAny(base, "[!") {
		return base, incoming, nil
	}
	before := maps.Clone(w.s.paths)
	if w.baseCursor > 0 && w.baseCursor < w.s.cursor {
		rows, err := w.s.db.Query(`SELECT p.id,p.path FROM vault_paths p WHERE p.cursor=(SELECT max(x.cursor) FROM vault_paths x WHERE x.id=p.id AND x.cursor<=?) AND p.id IN (SELECT id FROM vault_paths WHERE cursor>?)`, w.baseCursor, w.baseCursor)
		if err != nil {
			return "", "", err
		}
		defer rows.Close()
		for rows.Next() {
			var id, p string
			if err = rows.Scan(&id, &p); err != nil {
				return "", "", err
			}
			if p != "" && before[id] != "" {
				before[id] = p
			}
		}
		if err = rows.Err(); err != nil {
			return "", "", err
		}
	}
	src := w.b.SubmittedPath
	if src == "" {
		src = h.Path
	}
	before[h.ID] = src
	// A colliding upload from this device may have received a suffix while its
	// dependent note was queued. Prefer that device's actual blob, not another
	// device's attachment which happened to win the spelling.
	rows, err := w.s.db.Query(`SELECT r.id,o.submitted_path,json_extract(CAST(r.head AS TEXT),'$.path') FROM vault_operations o JOIN vault_revisions r ON o.cursor=r.cursor WHERE o.device=? AND o.cursor>? AND o.submitted_path<>'' ORDER BY o.cursor`, w.b.Op.DeviceID, w.baseCursor)
	if err != nil {
		return "", "", err
	}
	defer rows.Close()
	for rows.Next() {
		var id, p, saved string
		if err = rows.Scan(&id, &p, &saved); err != nil {
			return "", "", err
		}
		target := w.heads[id]
		if target == nil || target.Kind != KindAsset || target.Deleted || target.Path == p {
			continue
		}
		taken := false
		for k, v := range before {
			if v == p && k != id {
				if saved == p {
					taken = true
					continue
				}
				delete(before, k)
			}
		}
		if !taken {
			before[id] = p
		}
	}
	if err = rows.Err(); err != nil {
		return "", "", err
	}
	if maps.Equal(before, w.s.paths) {
		return base, incoming, nil
	}
	if !ValidPath(src) {
		return "", "", errors.New("invalid source path")
	}
	old := links.NewIndex(before)
	return old.Rewrite(base, src, h.Path, w.s.index), old.Rewrite(incoming, src, h.Path, w.s.index), nil
}
