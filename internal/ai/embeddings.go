package ai

import (
	"cmp"
	"context"
	"maps"
	"path"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"folio/internal/offset"
	"folio/internal/vault"
)

const embeddingsSchema = `
CREATE TABLE IF NOT EXISTS ai_search_embeddings (
 model_key TEXT NOT NULL,
 entry_id TEXT NOT NULL,
 chunk_idx INTEGER NOT NULL,
 content_hash TEXT NOT NULL,
 page INTEGER NOT NULL DEFAULT 0,
 from_off INTEGER NOT NULL DEFAULT 0,
 excerpt TEXT NOT NULL DEFAULT '',
 dims INTEGER NOT NULL,
 vec BLOB NOT NULL,
 PRIMARY KEY (model_key, entry_id, chunk_idx)
);
CREATE INDEX IF NOT EXISTS ai_search_embeddings_model ON ai_search_embeddings(model_key);
`

const (
	chunkMaxRunes     = 1400
	chunkOverlapRunes = 160
	embedBatchSize    = 8
	semanticMinCosine = 0.28
	semanticMaxHits   = 30
	hybridMaxHits     = 100
	queryCacheCap     = 64
	queryEmbedTimeout = 4 * time.Second
)

// pdfTextStore is the optional interface on *vault.Store providing cached PDF pages
// and offline lexical index counts without coupling vault to ai.
type pdfTextStore interface {
	PDFPages(id string) (title string, pages []string, ok bool)
	SearchStats() vault.SearchIndexStats
}

type searchChunk struct {
	text    string
	page    int
	fromOff int
	excerpt string
}

type semanticCandidate struct {
	hit vault.Hit
	sim float32
}

type cachedQueryVec struct {
	model string
	query string
	vec   []float32
}

type searchIndexer struct {
	mu           sync.Mutex
	desiredModel string
	activeModel  string
	state        string // "idle" | "indexing" | "ready" | "error"
	indexedFiles int
	totalFiles   int
	lastError    string
	cancelRun    context.CancelFunc
	wake         chan struct{}

	qMu        sync.Mutex
	queryCache []cachedQueryVec
}

func newSearchIndexer() *searchIndexer {
	return &searchIndexer{
		state: "idle",
		wake:  make(chan struct{}, 1),
	}
}

func (idx *searchIndexer) notify() {
	select {
	case idx.wake <- struct{}{}:
	default:
	}
}

// setDesiredModel updates the target semantic embedding model without blocking.
// If the new model already has cached vectors, it activates immediately; otherwise
// the previous activeModel stays live while the new model indexes in the background.
func (s *Service) setDesiredEmbeddingModel(model string) {
	model = strings.TrimSpace(model)
	idx := s.indexer
	idx.mu.Lock()
	changed := idx.desiredModel != model
	idx.desiredModel = model
	if model == "" {
		if idx.cancelRun != nil {
			idx.cancelRun()
			idx.cancelRun = nil
		}
		idx.activeModel = ""
		idx.state = "idle"
		idx.indexedFiles = 0
		idx.totalFiles = 0
		idx.lastError = ""
		idx.mu.Unlock()
		return
	}
	if changed && idx.cancelRun != nil {
		idx.cancelRun()
		idx.cancelRun = nil
	}
	idx.lastError = ""
	// If this model already has cached embeddings in SQLite, activate it immediately
	// so reverting to a previously tested model is instant.
	if s.cachedChunkCount(model) > 0 {
		idx.activeModel = model
		idx.state = "ready"
	}
	idx.mu.Unlock()
	idx.notify()
}

// ReindexSearch triggers a background indexing pass for the configured semantic model.
// When force is true, existing vectors for that model are cleared so every file is re-embedded.
func (s *Service) ReindexSearch(ctx context.Context, force bool) {
	idx := s.indexer
	idx.mu.Lock()
	model := idx.desiredModel
	if idx.cancelRun != nil {
		idx.cancelRun()
		idx.cancelRun = nil
	}
	idx.lastError = ""
	idx.mu.Unlock()
	if model == "" {
		return
	}
	if force {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=?`, model)
		idx.mu.Lock()
		if idx.activeModel == model {
			idx.activeModel = ""
		}
		idx.mu.Unlock()
	}
	idx.notify()
}

// CancelSearchReindex stops any in-progress background embedding pass.
func (s *Service) CancelSearchReindex() {
	idx := s.indexer
	idx.mu.Lock()
	if idx.cancelRun != nil {
		idx.cancelRun()
		idx.cancelRun = nil
	}
	if idx.state == "indexing" {
		if idx.activeModel != "" {
			idx.state = "ready"
		} else {
			idx.state = "idle"
		}
	}
	idx.mu.Unlock()
}

// ClearSearchIndex deletes stored derived embeddings for modelKey (or all models if empty).
func (s *Service) ClearSearchIndex(ctx context.Context, modelKey string) error {
	modelKey = strings.TrimSpace(modelKey)
	idx := s.indexer
	idx.mu.Lock()
	if modelKey == "" || modelKey == idx.desiredModel {
		if idx.cancelRun != nil {
			idx.cancelRun()
			idx.cancelRun = nil
		}
	}
	if modelKey == "" || modelKey == idx.activeModel {
		idx.activeModel = ""
		if idx.desiredModel == "" || idx.desiredModel == modelKey {
			idx.state = "idle"
		}
	}
	idx.mu.Unlock()

	if modelKey == "" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings`)
		return err
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=?`, modelKey)
	return err
}

// StartSearchIndexer runs the background semantic embedding indexer until ctx ends.
func (s *Service) StartSearchIndexer(ctx context.Context) {
	events, stop := s.changed()
	defer stop()

	// Run initial pass if a semantic model is already configured.
	s.runIndexPass(ctx, true)

	for {
		select {
		case <-ctx.Done():
			return
		case <-s.closing:
			return
		case <-s.indexer.wake:
			s.runIndexPass(ctx, true)
		case <-events:
			// Debounce rapid note edits before incrementally re-embedding changed files.
			timer := time.NewTimer(1500 * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-s.closing:
				timer.Stop()
				return
			case <-s.indexer.wake:
				timer.Stop()
			case <-timer.C:
			}
			s.runIndexPass(ctx, true)
		}
	}
}

// IndexSearchNow runs one synchronous indexing pass for the configured semantic model.
// Intended for tests and deterministic verification.
func (s *Service) IndexSearchNow(ctx context.Context) {
	s.runIndexPass(ctx, false)
}

func (s *Service) runIndexPass(parent context.Context, pace bool) {
	idx := s.indexer
	idx.mu.Lock()
	model := idx.desiredModel
	if model == "" {
		idx.mu.Unlock()
		return
	}
	runCtx, cancel := context.WithCancel(parent)
	idx.cancelRun = cancel
	idx.mu.Unlock()

	defer func() {
		cancel()
		idx.mu.Lock()
		idx.cancelRun = nil
		idx.mu.Unlock()
	}()

	prov, rawModel, err := s.providerFor(model)
	if err != nil {
		idx.mu.Lock()
		if idx.desiredModel == model {
			idx.state = "error"
			idx.lastError = "Selected embedding provider is unavailable."
		}
		idx.mu.Unlock()
		return
	}

	isLocal := false
	if oa, ok := prov.(*openAI); ok {
		isLocal = oa.local
	}

	type docJob struct {
		id    string
		path  string
		hash  string
		isPDF bool
	}

	entries, _ := s.docs.Tree()
	pdfStore, _ := s.docs.(pdfTextStore)

	var jobs []docJob
	activeIDs := make(map[string]bool)
	for _, e := range entries {
		if e.Deleted {
			continue
		}
		switch {
		case e.Kind == vault.KindNote && e.Hash != "":
			jobs = append(jobs, docJob{id: e.ID, path: e.Path, hash: e.Hash})
			activeIDs[e.ID] = true
		case e.Kind == vault.KindAsset && vault.IsPDF(e.Path) && e.Hash != "" && pdfStore != nil:
			if _, pages, ok := pdfStore.PDFPages(e.ID); ok && len(pages) > 0 {
				jobs = append(jobs, docJob{id: e.ID, path: e.Path, hash: e.Hash, isPDF: true})
				activeIDs[e.ID] = true
			}
		}
	}

	// Read existing content hashes for this model.
	existing := make(map[string]string)
	rows, err := s.db.QueryContext(runCtx, `SELECT DISTINCT entry_id, content_hash FROM ai_search_embeddings WHERE model_key=?`, model)
	if err != nil {
		return
	}
	for rows.Next() {
		var id, hash string
		if rows.Scan(&id, &hash) == nil {
			existing[id] = hash
		}
	}
	rows.Close()

	// Remove deleted or trashed entries for this model.
	for id := range existing {
		if !activeIDs[id] {
			_, _ = s.db.ExecContext(runCtx, `DELETE FROM ai_search_embeddings WHERE model_key=? AND entry_id=?`, model, id)
		}
	}

	var todo []docJob
	upToDate := 0
	for _, j := range jobs {
		if existing[j.id] == j.hash {
			upToDate++
			continue
		}
		todo = append(todo, j)
	}

	if len(todo) == 0 {
		idx.mu.Lock()
		if idx.desiredModel == model {
			idx.activeModel = model
			idx.state = "ready"
			idx.indexedFiles = len(jobs)
			idx.totalFiles = len(jobs)
			idx.lastError = ""
		}
		idx.mu.Unlock()
		return
	}

	idx.mu.Lock()
	if idx.desiredModel != model {
		idx.mu.Unlock()
		return
	}
	idx.state = "indexing"
	idx.indexedFiles = upToDate
	idx.totalFiles = len(jobs)
	idx.lastError = ""
	idx.mu.Unlock()

	useE5 := isE5Model(rawModel)
	batchDelay := 20 * time.Millisecond
	if isLocal {
		batchDelay = 120 * time.Millisecond
	}

	done := upToDate
	for _, j := range todo {
		if runCtx.Err() != nil {
			return
		}
		if pace {
			s.waitForQuietRuns(runCtx)
			if runCtx.Err() != nil {
				return
			}
		}

		var chunks []searchChunk
		if j.isPDF {
			title, pages, ok := pdfStore.PDFPages(j.id)
			if !ok {
				continue
			}
			chunks = chunkPDF(j.path, title, pages)
		} else {
			doc, err := s.docs.Read(j.id)
			if err != nil {
				continue
			}
			chunks = chunkNote(j.path, doc.Text)
		}

		if len(chunks) == 0 {
			_, _ = s.db.ExecContext(runCtx, `DELETE FROM ai_search_embeddings WHERE model_key=? AND entry_id=?`, model, j.id)
			done++
			idx.mu.Lock()
			idx.indexedFiles = done
			idx.mu.Unlock()
			continue
		}

		vectors := make([][]float32, 0, len(chunks))
		for start := 0; start < len(chunks); start += embedBatchSize {
			if runCtx.Err() != nil {
				return
			}
			end := min(start+embedBatchSize, len(chunks))
			inputs := make([]string, end-start)
			for i, ch := range chunks[start:end] {
				if useE5 {
					inputs[i] = "passage: " + ch.text
				} else {
					inputs[i] = ch.text
				}
			}
			vecs, err := prov.embed(runCtx, rawModel, inputs)
			if err != nil {
				if runCtx.Err() != nil {
					return
				}
				idx.mu.Lock()
				if idx.desiredModel == model {
					idx.state = "error"
					idx.lastError = "Embedding failed: " + err.Error()
				}
				idx.mu.Unlock()
				return
			}
			vectors = append(vectors, vecs...)
			if pace && end < len(chunks) {
				timer := time.NewTimer(batchDelay)
				select {
				case <-runCtx.Done():
					timer.Stop()
					return
				case <-timer.C:
				}
			}
		}

		tx, err := s.db.BeginTx(runCtx, nil)
		if err != nil {
			return
		}
		if _, err := tx.ExecContext(runCtx, `DELETE FROM ai_search_embeddings WHERE model_key=? AND entry_id=?`, model, j.id); err != nil {
			tx.Rollback()
			return
		}
		stmt, err := tx.PrepareContext(runCtx,
			`INSERT INTO ai_search_embeddings(model_key, entry_id, chunk_idx, content_hash, page, from_off, excerpt, dims, vec) VALUES (?,?,?,?,?,?,?,?,?)`)
		if err != nil {
			tx.Rollback()
			return
		}
		for ci, ch := range chunks {
			vec := vectors[ci]
			if _, err := stmt.ExecContext(runCtx, model, j.id, ci, j.hash, ch.page, ch.fromOff, ch.excerpt, len(vec), encodeVec(vec)); err != nil {
				stmt.Close()
				tx.Rollback()
				return
			}
		}
		stmt.Close()
		if err := tx.Commit(); err != nil {
			return
		}

		done++
		idx.mu.Lock()
		idx.indexedFiles = done
		idx.mu.Unlock()

		if pace {
			timer := time.NewTimer(batchDelay)
			select {
			case <-runCtx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
	}

	idx.mu.Lock()
	if idx.desiredModel == model {
		idx.activeModel = model
		idx.state = "ready"
		idx.indexedFiles = len(jobs)
		idx.totalFiles = len(jobs)
		idx.lastError = ""
	}
	idx.mu.Unlock()
}

// waitForQuietRuns yields politely while an AI chat response is actively streaming so
// local embedding jobs never compete with interactive chat on a Raspberry Pi 5.
func (s *Service) waitForQuietRuns(ctx context.Context) {
	for {
		s.mu.Lock()
		busy := len(s.active) > 0
		s.mu.Unlock()
		if !busy {
			return
		}
		timer := time.NewTimer(500 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (s *Service) cachedChunkCount(model string) int {
	var count int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM ai_search_embeddings WHERE model_key=?`, model).Scan(&count)
	return count
}

// SearchIndexStatus returns offline lexical/PDF counts plus live semantic index progress.
func (s *Service) SearchIndexStatus() SearchIndexStatus {
	var offline vault.SearchIndexStats
	if ps, ok := s.docs.(pdfTextStore); ok {
		offline = ps.SearchStats()
	}

	idx := s.indexer
	idx.mu.Lock()
	status := SearchIndexStatus{
		Offline:      offline,
		State:        idx.state,
		DesiredModel: idx.desiredModel,
		ActiveModel:  idx.activeModel,
		IndexedFiles: idx.indexedFiles,
		TotalFiles:   idx.totalFiles,
		Error:        idx.lastError,
	}
	idx.mu.Unlock()

	rows, err := s.db.Query(`SELECT model_key, COUNT(DISTINCT entry_id), COUNT(*), COALESCE(SUM(LENGTH(vec)), 0) FROM ai_search_embeddings GROUP BY model_key ORDER BY model_key`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var cm CachedEmbeddingModel
			if rows.Scan(&cm.Model, &cm.Files, &cm.Chunks, &cm.Bytes) == nil {
				status.CachedModels = append(status.CachedModels, cm)
				if cm.Model == status.ActiveModel || (status.ActiveModel == "" && cm.Model == status.DesiredModel) {
					status.Chunks = cm.Chunks
					status.Bytes = cm.Bytes
				}
			}
		}
	}
	return status
}

// HybridSearch merges offline lexical hits with semantic vector hits via Reciprocal Rank
// Fusion (RRF). Falls back transparently to lexical when semantic search is off, unready,
// or unreachable.
func (s *Service) HybridSearch(ctx context.Context, query, folder string, lexical []vault.Hit) []vault.Hit {
	query = strings.TrimSpace(query)
	if query == "" {
		return lexical
	}
	idx := s.indexer
	idx.mu.Lock()
	model := idx.activeModel
	idx.mu.Unlock()
	if model == "" {
		return lexical
	}
	prov, rawModel, err := s.providerFor(model)
	if err != nil {
		return lexical
	}

	qVec, err := s.embedQuery(ctx, model, prov, rawModel, query)
	if err != nil || len(qVec) == 0 {
		return lexical
	}

	// Build allowed entry set within folder.
	folder = strings.Trim(folder, "/")
	entries, _ := s.docs.Tree()
	allowed := make(map[string]vault.Entry, len(entries))
	for _, e := range entries {
		if e.Deleted || e.Kind == vault.KindFolder {
			continue
		}
		if folder != "" && e.Path != folder && !strings.HasPrefix(e.Path, folder+"/") {
			continue
		}
		allowed[e.ID] = e
	}
	if len(allowed) == 0 {
		return lexical
	}

	rows, err := s.db.QueryContext(ctx,
		`SELECT entry_id, page, from_off, excerpt, dims, vec FROM ai_search_embeddings WHERE model_key=?`, model)
	if err != nil {
		return lexical
	}
	defer rows.Close()

	bestByEntry := make(map[string]semanticCandidate)
	for rows.Next() {
		if ctx.Err() != nil {
			return lexical
		}
		var entryID, excerpt string
		var page, fromOff, dims int
		var blob []byte
		if err := rows.Scan(&entryID, &page, &fromOff, &excerpt, &dims, &blob); err != nil {
			continue
		}
		if dims != len(qVec) {
			continue
		}
		entry, ok := allowed[entryID]
		if !ok {
			continue
		}
		sim := dotProductBlob(qVec, blob)
		if sim < semanticMinCosine {
			continue
		}
		prev, seen := bestByEntry[entryID]
		if !seen || sim > prev.sim {
			bestByEntry[entryID] = semanticCandidate{
				hit: vault.Hit{
					ID:       entryID,
					Path:     entry.Path,
					Excerpt:  excerpt,
					From:     fromOff,
					Page:     page,
					Semantic: true,
				},
				sim: sim,
			}
		}
	}
	if len(bestByEntry) == 0 {
		return lexical
	}

	semList := slices.Collect(maps.Values(bestByEntry))
	slices.SortFunc(semList, func(a, b semanticCandidate) int {
		if a.sim != b.sim {
			if a.sim > b.sim {
				return -1
			}
			return 1
		}
		return strings.Compare(a.hit.Path, b.hit.Path)
	})
	if len(semList) > semanticMaxHits {
		semList = semList[:semanticMaxHits]
	}

	return fuseRRF(lexical, semList)
}

func fuseRRF(lexical []vault.Hit, semantic []semanticCandidate) []vault.Hit {
	const rrfK = 60.0
	type merged struct {
		hit   vault.Hit
		score float64
		order int
	}
	byID := make(map[string]*merged, len(lexical)+len(semantic))
	for i, h := range lexical {
		// Keep lexical hits slightly boosted so exact title/phrase matches stay on top.
		score := 1.15 / (rrfK + float64(i+1))
		byID[h.ID] = &merged{hit: h, score: score, order: i}
	}
	for j, s := range semantic {
		// Scale semantic contribution modestly when similarity is strong.
		weight := 1.0
		if s.sim < 0.35 {
			weight = 0.65
		}
		score := weight / (rrfK + float64(j+1))
		if m, exists := byID[s.hit.ID]; exists {
			m.score += score
		} else {
			byID[s.hit.ID] = &merged{hit: s.hit, score: score, order: len(lexical) + j}
		}
	}
	list := slices.Collect(maps.Values(byID))
	slices.SortFunc(list, func(a, b *merged) int {
		if a.score != b.score {
			if a.score > b.score {
				return -1
			}
			return 1
		}
		return cmp.Compare(a.order, b.order)
	})
	if len(list) > hybridMaxHits {
		list = list[:hybridMaxHits]
	}
	out := make([]vault.Hit, len(list))
	for i, m := range list {
		out[i] = m.hit
	}
	return out
}

func (s *Service) embedQuery(ctx context.Context, modelKey string, prov provider, rawModel, query string) ([]float32, error) {
	idx := s.indexer
	idx.qMu.Lock()
	for _, entry := range idx.queryCache {
		if entry.model == modelKey && entry.query == query {
			idx.qMu.Unlock()
			return entry.vec, nil
		}
	}
	idx.qMu.Unlock()

	input := query
	if isE5Model(rawModel) {
		input = "query: " + query
	}
	qCtx, cancel := context.WithTimeout(ctx, queryEmbedTimeout)
	defer cancel()
	vecs, err := prov.embed(qCtx, rawModel, []string{input})
	if err != nil || len(vecs) == 0 {
		return nil, err
	}
	vec := vecs[0]

	idx.qMu.Lock()
	if len(idx.queryCache) >= queryCacheCap {
		idx.queryCache = idx.queryCache[1:]
	}
	idx.queryCache = append(idx.queryCache, cachedQueryVec{model: modelKey, query: query, vec: vec})
	idx.qMu.Unlock()
	return vec, nil
}

func isE5Model(rawModel string) bool {
	lower := strings.ToLower(rawModel)
	return strings.Contains(lower, "e5-") || strings.Contains(lower, "/e5") || strings.HasPrefix(lower, "e5")
}

// chunkNote splits a Markdown note into heading-aware, overlapping chunks suitable for
// multilingual embedding models (typically 512+ token context windows).
func chunkNote(notePath, text string) []searchChunk {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return nil
	}
	title := strings.TrimSuffix(path.Base(notePath), path.Ext(notePath))

	type section struct {
		heading string
		start   int // byte offset in text
		body    string
	}
	var sections []section
	curHeading := ""
	curStart := 0
	var curBuf strings.Builder

	flush := func(nextStart int) {
		body := strings.TrimSpace(curBuf.String())
		if body != "" {
			sections = append(sections, section{heading: curHeading, start: curStart, body: body})
		}
		curBuf.Reset()
		curStart = nextStart
	}

	pos := 0
	for line := range strings.SplitAfterSeq(text, "\n") {
		lt := strings.TrimLeft(line, " \t")
		if strings.HasPrefix(lt, "#") {
			hashes := 0
			for hashes < len(lt) && hashes < 6 && lt[hashes] == '#' {
				hashes++
			}
			if hashes > 0 && hashes < len(lt) && (lt[hashes] == ' ' || lt[hashes] == '\t') {
				flush(pos)
				curHeading = strings.TrimSpace(lt[hashes:])
			}
		}
		curBuf.WriteString(line)
		pos += len(line)
	}
	flush(pos)

	var chunks []searchChunk
	for _, sec := range sections {
		prefix := title
		if sec.heading != "" {
			prefix += " — " + sec.heading
		}
		parts := splitRunes(sec.body, chunkMaxRunes, chunkOverlapRunes)
		for pi, part := range parts {
			partText := strings.TrimSpace(part.text)
			if partText == "" {
				continue
			}
			byteAt := min(sec.start+part.byteOff, len(text))
			if pi == 0 {
				byteAt = sec.start
			}
			chunks = append(chunks, searchChunk{
				text:    prefix + "\n\n" + partText,
				fromOff: offset.UTF16(text[:byteAt]),
				excerpt: makeExcerpt(partText),
			})
		}
	}
	return chunks
}

// chunkPDF splits extracted PDF pages into overlapping chunks while preserving 1-indexed page numbers.
func chunkPDF(pdfPath, pdfTitle string, pages []string) []searchChunk {
	label := strings.TrimSpace(pdfTitle)
	if label == "" {
		label = strings.TrimSuffix(path.Base(pdfPath), path.Ext(pdfPath))
	}
	var chunks []searchChunk
	for i, pageText := range pages {
		trimmed := strings.TrimSpace(pageText)
		if trimmed == "" {
			continue
		}
		parts := splitRunes(trimmed, chunkMaxRunes, chunkOverlapRunes)
		for _, part := range parts {
			partText := strings.TrimSpace(part.text)
			if partText == "" {
				continue
			}
			chunks = append(chunks, searchChunk{
				text:    label + "\n\n" + partText,
				page:    i + 1,
				excerpt: makeExcerpt(partText),
			})
		}
	}
	return chunks
}

type runeSlice struct {
	text    string
	byteOff int
}

func splitRunes(s string, maxRunes, overlap int) []runeSlice {
	if utf8.RuneCountInString(s) <= maxRunes {
		return []runeSlice{{text: s, byteOff: 0}}
	}
	// Map rune indices to byte offsets once.
	offsets := make([]int, 0, utf8.RuneCountInString(s)+1)
	for i := range s {
		offsets = append(offsets, i)
	}
	offsets = append(offsets, len(s))
	total := len(offsets) - 1

	var out []runeSlice
	step := max(maxRunes-overlap, 1)
	for start := 0; start < total; start += step {
		end := min(start+maxRunes, total)
		// Prefer breaking on a newline or space near the end of the window.
		if end < total {
			limit := max(start+maxRunes/2, end-200)
			for probe := end; probe > limit; probe-- {
				b := s[offsets[probe-1]]
				if b == '\n' || b == ' ' {
					end = probe
					break
				}
			}
		}
		out = append(out, runeSlice{text: s[offsets[start]:offsets[end]], byteOff: offsets[start]})
		if end >= total {
			break
		}
	}
	return out
}

func makeExcerpt(text string) string {
	collapsed := strings.Join(strings.Fields(text), " ")
	if len(collapsed) <= 200 {
		return collapsed
	}
	cut := offset.Left(collapsed, 196)
	if sp := strings.LastIndexByte(cut, ' '); sp > 120 {
		cut = cut[:sp]
	}
	return cut + "…"
}
