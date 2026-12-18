package vault

import (
	"cmp"
	"errors"
	"maps"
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
		if !h.Deleted && h.Kind != "folder" {
			paths[id] = h.Path
		}
	}
	return paths
}
func (s *Store) reindex() {
	s.paths = pathsFor(s.items)
	s.index = links.NewIndex(s.paths)
	s.refs = map[string][]links.Reference{}
	s.inbound = map[string]map[string]bool{}
	for _, h := range s.items {
		s.indexNote(h)
	}
}
func (s *Store) indexNote(h *item) {
	if h.Kind != "note" || h.Deleted {
		return
	}
	for _, r := range s.refs[h.ID] {
		delete(s.inbound[r.ID], h.ID)
	}
	rs := s.index.Parse(h.Text, h.Path)
	s.refs[h.ID] = rs
	for _, r := range rs {
		if s.inbound[r.ID] == nil {
			s.inbound[r.ID] = map[string]bool{}
		}
		s.inbound[r.ID][h.ID] = true
	}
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

func (s *Store) Search(query, folder string) []Hit {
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
	s.mu.RLock()
	defer s.mu.RUnlock()
	fuzzy := compileFuzzy(query)
	var ranked [4][]Hit
	if h := s.items[folder]; h != nil && h.Kind == "folder" {
		folder = h.Path
	}
	for id, h := range s.items {
		if h.Kind != "note" || h.Deleted || !nested(h.Path, folder) {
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
		ranked[distance] = append(ranked[distance], Hit{id, h.Path, strings.TrimSpace(h.Text[lo:hi]), from})
	}
	for _, hits := range ranked {
		sortHits(hits)
		out = append(out, hits...)
	}
	return out
}
func (w *work) rewriteMoves() error {
	affected := map[string]bool{}
	for id, h := range w.heads {
		old := w.s.items[id]
		if old == nil || h.Deleted || old.Path == h.Path {
			continue
		}
		if h.Kind == "note" {
			affected[id] = true
		}
		for src := range w.s.inbound[id] {
			affected[src] = true
		}
	}
	if len(affected) == 0 {
		return nil
	}
	after := links.NewIndex(pathsFor(w.heads))
	for id := range affected {
		h := w.heads[id]
		if h.Deleted {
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
	rows, err := w.s.db.Query(`SELECT r.id,o.submitted_path FROM vault_operations o JOIN vault_revisions r ON o.cursor=r.cursor WHERE o.device=? AND o.cursor>? AND o.submitted_path<>'' ORDER BY o.cursor`, w.b.Op.DeviceID, w.baseCursor)
	if err != nil {
		return "", "", err
	}
	defer rows.Close()
	for rows.Next() {
		var id, p string
		if err = rows.Scan(&id, &p); err != nil {
			return "", "", err
		}
		target := w.heads[id]
		if target == nil || target.Kind != "asset" || target.Deleted || target.Path == p {
			continue
		}
		for k, v := range before {
			if v == p && k != id {
				delete(before, k)
			}
		}
		before[id] = p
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
