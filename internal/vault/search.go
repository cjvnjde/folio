package vault

import (
	"cmp"
	"context"
	"math"
	"path"
	"regexp"
	"slices"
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

// searchable is what the index keeps of a text to search it faster and score
// relevance with BM25. The zero value is right for a text that is in its links.Form.
type searchable struct {
	pairs    *pairFilter
	form     string         // the links.Form of the text, if it is another one
	terms    map[string]int // folded Unicode token counts in the text
	headings map[string]int // folded Unicode token counts in Markdown headings
	tokens   int            // total token count
}

func newSearchable(text string) searchable {
	s := searchable{pairs: indexPairs(text)}
	if s.pairs == nil { // Only ASCII has a filter, and just one form.
		if form := links.Form(text); form != text {
			s.form = form
		}
	}
	s.terms, s.headings, s.tokens = tokenizeText(text)
	return s
}

// tokenizeText extracts folded Unicode word frequencies and heading token counts
// for BM25 relevance scoring across multilingual text (English, Ukrainian, etc.).
func tokenizeText(text string) (terms, headings map[string]int, total int) {
	if text == "" {
		return nil, nil, 0
	}
	terms = make(map[string]int)
	for line := range strings.SplitSeq(text, "\n") {
		trimmed := strings.TrimLeft(line, " \t")
		inHeading := isHeadingLine(trimmed)
		for tok := range wordsOf(line) {
			folded := links.Fold(tok)
			terms[folded]++
			total++
			if inHeading {
				if headings == nil {
					headings = make(map[string]int)
				}
				headings[folded]++
			}
		}
	}
	return terms, headings, total
}

func isHeadingLine(trimmed string) bool {
	if !strings.HasPrefix(trimmed, "#") {
		return false
	}
	i := 0
	for i < len(trimmed) && i < 6 && trimmed[i] == '#' {
		i++
	}
	return i > 0 && i < len(trimmed) && (trimmed[i] == ' ' || trimmed[i] == '\t')
}

// wordsOf yields contiguous runs of Unicode letters and digits from s, each letter with
// its marks. Many scripts write vowels as marks.
func wordsOf(s string) func(func(string) bool) {
	return func(yield func(string) bool) {
		start := -1
		for i, r := range s {
			if unicode.IsLetter(r) || unicode.IsDigit(r) || start >= 0 && unicode.IsMark(r) {
				if start < 0 {
					start = i
				}
			} else if start >= 0 {
				if !yield(s[start:i]) {
					return
				}
				start = -1
			}
		}
		if start >= 0 {
			yield(s[start:])
		}
	}
}

func tokenizeSimple(text string) map[string]int {
	if text == "" {
		return nil
	}
	terms := make(map[string]int)
	for tok := range wordsOf(text) {
		terms[links.Fold(tok)]++
	}
	return terms
}

// The words of a query can be anywhere in a note, in any order. They are found in either
// form of their accents, because everything is compared by its links.Form.
type wordSearch struct {
	words []searchWord
	// What the relevance counts: the words in the parts that the index has, so "node.js" is
	// "node" and "js".
	terms []string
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
	for _, field := range fields {
		for part := range wordsOf(field) {
			if term := links.Fold(part); !slices.Contains(q.terms, term) {
				q.terms = append(q.terms, term)
			}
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

func docTitle(p string) string {
	name := path.Base(p)
	if ext := path.Ext(name); ext != "" {
		name = name[:len(name)-len(ext)]
	}
	return name
}

// scoredHit pairs a Hit with its BM25 + structural relevance score within its rank tier.
type scoredHit struct {
	hit   Hit
	score float64
}

// bm25Score computes a BM25 + title/heading/proximity relevance score for a matched document.
func bm25Score(q *wordSearch, title string, doc searchable, df map[string]int, totalDocs int, avgDL float64, from, to int) float64 {
	const k1 = 1.2
	const b = 0.75
	if totalDocs < 1 {
		totalDocs = 1
	}
	if avgDL < 1 {
		avgDL = 1
	}
	titleTerms := tokenizeSimple(title)
	dl := float64(max(doc.tokens, 1))
	score := 0.0
	for _, term := range q.terms {
		docFreq := df[term]
		idf := math.Log(1.0 + (float64(totalDocs-docFreq)+0.5)/(float64(docFreq)+0.5))

		// Body term frequency (exact token match, or substring fallback at 0.7x).
		tf := float64(doc.terms[term])
		if tf == 0 && len(term) >= 2 {
			for k, count := range doc.terms {
				if strings.Contains(k, term) {
					tf += float64(count) * 0.7
				}
			}
		}
		if tf > 0 {
			score += idf * (tf * (k1 + 1)) / (tf + k1*(1-b+b*dl/avgDL))
		}
		// Title match boost (strongest structural signal).
		if titleTerms[term] > 0 {
			score += 3.0 * idf
		} else if len(term) >= 2 {
			for k := range titleTerms {
				if strings.Contains(k, term) {
					score += 1.8 * idf
					break
				}
			}
		}
		// Heading match boost.
		if doc.headings[term] > 0 {
			score += 1.5 * idf
		}
	}
	// Exact phrase in title bonus.
	if len(q.words) > 1 && q.phrase.MatchString(title) {
		score += 4.0
	}
	// Tight proximity bonus in body.
	if len(q.words) > 1 && from >= 0 && to > from && to-from <= 120 {
		score += 0.8
	}
	return score
}

func sortScoredHits(list []scoredHit) []Hit {
	slices.SortFunc(list, func(a, b scoredHit) int {
		if a.score != b.score {
			if a.score > b.score {
				return -1
			}
			return 1
		}
		return cmp.Or(natural(a.hit.Path, b.hit.Path), strings.Compare(a.hit.Path, b.hit.Path), cmp.Compare(a.hit.From, b.hit.From), cmp.Compare(a.hit.Page, b.hit.Page))
	})
	out := make([]Hit, len(list))
	for i, s := range list {
		out[i] = s.hit
	}
	return out
}

// SearchContext finds the notes and indexed PDFs with all words of the query.
// Exact-phrase matches come first, then all-word matches ranked by BM25 + title/heading
// relevance, then small typos. It stops without a result when the context ends.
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

// search returns the notes and indexed PDFs with a word in their text, by rank tier
// and sorted by BM25 + structural relevance within each tier.
func (s *Store) search(ctx context.Context, q *wordSearch, folder string, name func(path string) string) (ranked [2 + maxTypos][]Hit) {
	folder = strings.TrimSuffix(folder, "/")
	// Store heads are immutable after publication. Writers don't wait for the scan.
	type noteCandidate struct {
		head  *item
		known searchable
	}
	type docCandidate struct {
		head  *item
		doc   *indexedPDF
		isPDF bool
	}
	isDocument := s.documents()
	s.mu.RLock()
	notes := make([]noteCandidate, 0, len(s.items))
	var docs []docCandidate
	if h := s.items[folder]; h != nil && h.Kind == KindFolder {
		folder = h.Path
	}
	s.pdfMu.RLock()
	for id, h := range s.items {
		if h.Deleted || !nested(h.Path, folder) {
			continue
		}
		switch {
		case h.Kind == KindNote:
			notes = append(notes, noteCandidate{h, s.index.notes[id].search})
		case h.Kind == KindAsset && (IsPDF(h.Path) || isDocument(h.Path)) && h.Hash != "":
			if cached := s.pdfCache[h.Hash]; cached != nil && !cached.failed && len(cached.pages) > 0 {
				docs = append(docs, docCandidate{h, cached, IsPDF(h.Path)})
			}
		}
	}
	s.pdfMu.RUnlock()
	s.mu.RUnlock()

	// Compute corpus document frequencies and average length for BM25.
	df := make(map[string]int, len(q.terms))
	totalDocs := len(notes) + len(docs)
	totalTokens := 0
	for _, c := range notes {
		totalTokens += max(c.known.tokens, 1)
		for _, term := range q.terms {
			if c.known.terms[term] > 0 {
				df[term]++
			}
		}
	}
	for _, c := range docs {
		docTokens := 0
		seen := make(map[string]bool, len(q.terms))
		for _, ps := range c.doc.search {
			docTokens += ps.tokens
			for _, term := range q.terms {
				if !seen[term] && ps.terms[term] > 0 {
					seen[term] = true
					df[term]++
				}
			}
		}
		totalTokens += max(docTokens, 1)
	}
	avgDL := float64(totalTokens) / float64(max(totalDocs, 1))

	var buckets [2 + maxTypos][]scoredHit
	for _, c := range notes {
		if ctx.Err() != nil {
			return ranked
		}
		h := c.head
		title := name(h.Path)
		rank, from, to, ok := q.match(title, h.Text, c.known)
		if ok && from >= 0 {
			score := bm25Score(q, title, c.known, df, totalDocs, avgDL, from, to)
			buckets[rank] = append(buckets[rank], scoredHit{
				hit:   Hit{ID: h.ID, Path: h.Path, Excerpt: around(h.Text, from, to), From: offset.UTF16(h.Text[:from])},
				score: score,
			})
		}
	}

	for _, c := range docs {
		if ctx.Err() != nil {
			return ranked
		}
		h := c.head
		title := strings.TrimSpace(c.doc.title + " " + docTitle(h.Path))
		bestRank := len(buckets)
		bestScore := -1.0
		var bestHit Hit
		for i, pageText := range c.doc.pages {
			if pageText == "" {
				continue
			}
			ps := c.doc.search[i]
			rank, from, to, ok := q.match(title, pageText, ps)
			if !ok || from < 0 {
				continue
			}
			score := bm25Score(q, title, ps, df, totalDocs, avgDL, from, to)
			if rank < bestRank || (rank == bestRank && score > bestScore) {
				bestRank = rank
				bestScore = score
				page := 0
				if c.isPDF {
					page = i + 1
				}
				bestHit = Hit{
					ID:      h.ID,
					Path:    h.Path,
					Excerpt: around(pageText, from, to),
					Page:    page,
				}
			}
		}
		// Multi-word fallback across sections/pages of the same document: if every word
		// appears somewhere in the document, surface the section with the most words.
		if bestRank == len(buckets) && len(q.words) > 1 {
			if hit, score, ok := matchDocCrossPage(q, h, title, c.doc, c.isPDF, df, totalDocs, avgDL); ok {
				bestRank = 1
				bestScore = score * 0.85
				bestHit = hit
			}
		}
		if bestRank < len(buckets) {
			buckets[bestRank] = append(buckets[bestRank], scoredHit{hit: bestHit, score: bestScore})
		}
	}

	for i, list := range buckets {
		if len(list) > 0 {
			ranked[i] = sortScoredHits(list)
		}
	}
	return ranked
}

// matchDocCrossPage matches a multi-word query whose words appear across different pages
// or sections of a document, returning the section with the highest query coverage.
func matchDocCrossPage(q *wordSearch, h *item, title string, doc *indexedPDF, isPDF bool, df map[string]int, totalDocs int, avgDL float64) (Hit, float64, bool) {
	foundWord := make([]bool, len(q.words))
	foldedTitle := links.Form(title)
	for wi, w := range q.words {
		if w.exact.MatchString(foldedTitle) {
			foundWord[wi] = true
		}
	}
	bestPage, bestCount, bestFrom, bestTo := -1, 0, -1, 0
	for pi, pageText := range doc.pages {
		if pageText == "" {
			continue
		}
		ps := doc.search[pi]
		textForm := pageText
		if ps.form != "" {
			textForm = ps.form
		}
		pageHits, firstFrom, firstTo := 0, -1, 0
		for wi, w := range q.words {
			if w.ascii && !ps.pairs.possible(w.text, 0) {
				continue
			}
			if at := w.exact.FindStringIndex(textForm); at != nil {
				foundWord[wi] = true
				pageHits++
				if firstFrom < 0 {
					firstFrom, firstTo = at[0], at[1]
				}
			}
		}
		if pageHits > bestCount {
			bestCount, bestPage, bestFrom, bestTo = pageHits, pi, firstFrom, firstTo
		}
	}
	if bestPage < 0 {
		return Hit{}, 0, false
	}
	for _, ok := range foundWord {
		if !ok {
			return Hit{}, 0, false
		}
	}
	pageText := doc.pages[bestPage]
	if doc.search[bestPage].form != "" {
		bestFrom, bestTo = links.Written(pageText, bestFrom, bestTo)
	}
	score := bm25Score(q, title, doc.search[bestPage], df, totalDocs, avgDL, bestFrom, bestTo)
	page := 0
	if isPDF {
		page = bestPage + 1
	}
	return Hit{
		ID:      h.ID,
		Path:    h.Path,
		Excerpt: around(pageText, bestFrom, bestTo),
		Page:    page,
	}, score, true
}
