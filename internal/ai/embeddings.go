package ai

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"maps"
	"net/http"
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
CREATE TABLE IF NOT EXISTS ai_search_batch_jobs (
 model_key TEXT PRIMARY KEY,
 job_id TEXT NOT NULL,
 input_file TEXT NOT NULL DEFAULT '',
 manifest BLOB NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS ai_search_embeddings_purged AFTER INSERT ON vault_purged BEGIN
 DELETE FROM ai_search_embeddings WHERE entry_id = NEW.id;
END;
`

const (
	chunkMaxRunes            = 1400
	chunkOverlapRunes        = 160
	syncBatchMaxChunksRemote = 64
	syncBatchMaxRunesRemote  = 48_000
	syncBatchMaxChunksLocal  = 16
	syncBatchMaxRunesLocal   = 16_000
	defaultAsyncMinChunks    = 64
	defaultAsyncMinFiles     = 2
	defaultBatchPollInterval = 5 * time.Second
	semanticMinCosine        = 0.28
	semanticMaxHits          = 30
	queryCacheCap            = 64
	queryEmbedTimeout        = 4 * time.Second
)

// pdfTextStore is the optional interface on *vault.Store providing cached PDF pages
// and offline lexical index counts without coupling vault to ai.
type pdfTextStore interface {
	PDFPages(id string) (title string, pages []string, ok bool)
	SearchStats() vault.SearchIndexStats
}

// docTextStore extends pdfTextStore with cached extracted sections for rich documents
// (.docx, .xlsx, .pptx, .epub, .ipynb) as well as PDFs.
type docTextStore interface {
	DocumentSections(id string) (title string, sections []string, isPDF bool, ok bool)
}

type pdfIndexWatcher interface {
	WatchPDFIndex() (<-chan struct{}, func())
}

type searchChunk struct {
	text    string
	page    int
	fromOff int
	excerpt string
}

type preparedDoc struct {
	id     string
	hash   string
	chunks []searchChunk
}

// batchChunkMeta is persisted in ai_search_batch_jobs.manifest so an in-flight async
// batch job can be resumed after a server restart.
type batchChunkMeta struct {
	EntryID     string `json:"e"`
	ContentHash string `json:"h"`
	ChunkIdx    int    `json:"c"`
	Page        int    `json:"p,omitzero"`
	FromOff     int    `json:"f,omitzero"`
	Excerpt     string `json:"x,omitempty"`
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
	mu                sync.Mutex
	desiredModel      string
	activeModel       string
	state             string // "idle" | "indexing" | "ready" | "error"
	batchMode         bool
	paused            bool
	indexedFiles      int
	totalFiles        int
	lastError         string
	cancelRun         context.CancelFunc
	wake              chan struct{}
	asyncMinChunks    int
	asyncMinFiles     int
	batchPollInterval time.Duration

	qMu        sync.Mutex
	queryCache []cachedQueryVec
}

func newSearchIndexer() *searchIndexer {
	return &searchIndexer{
		state:             "idle",
		wake:              make(chan struct{}, 1),
		asyncMinChunks:    defaultAsyncMinChunks,
		asyncMinFiles:     defaultAsyncMinFiles,
		batchPollInterval: defaultBatchPollInterval,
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
	prevDesired := idx.desiredModel
	changed := prevDesired != model
	idx.desiredModel = model
	if model == "" {
		if idx.cancelRun != nil {
			idx.cancelRun()
			idx.cancelRun = nil
		}
		idx.activeModel = ""
		idx.state = "idle"
		idx.batchMode = false
		idx.paused = false
		idx.indexedFiles = 0
		idx.totalFiles = 0
		idx.lastError = ""
		idx.mu.Unlock()
		if prevDesired != "" {
			s.discardBatchJob(prevDesired, true)
		}
		return
	}
	if changed {
		idx.paused = false
		if idx.cancelRun != nil {
			idx.cancelRun()
			idx.cancelRun = nil
			idx.batchMode = false
		}
	}
	shouldWake := !idx.paused
	idx.lastError = ""
	// If this model already has cached embeddings in SQLite, activate it immediately
	// so reverting to a previously tested model is instant.
	if s.cachedChunkCount(model) > 0 {
		idx.activeModel = model
		idx.state = "ready"
	}
	idx.mu.Unlock()
	if changed && prevDesired != "" {
		s.discardBatchJob(prevDesired, true)
	}
	if shouldWake {
		idx.notify()
	}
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
	idx.paused = false
	idx.batchMode = false
	idx.lastError = ""
	idx.mu.Unlock()
	if model == "" {
		return
	}
	if force {
		s.discardBatchJob(model, true)
		_, _ = s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=?`, model)
		idx.mu.Lock()
		if idx.activeModel == model {
			idx.activeModel = ""
		}
		idx.mu.Unlock()
	}
	idx.notify()
}

// CancelSearchReindex stops any in-progress background embedding pass, cancels
// any remote async batch job, and pauses automatic indexing until the owner
// explicitly re-indexes or picks a new model.
func (s *Service) CancelSearchReindex() {
	idx := s.indexer
	idx.mu.Lock()
	model := idx.desiredModel
	if idx.cancelRun != nil {
		idx.cancelRun()
		idx.cancelRun = nil
	}
	idx.paused = true
	idx.batchMode = false
	if idx.state == "indexing" {
		if idx.activeModel != "" {
			idx.state = "ready"
		} else {
			idx.state = "idle"
		}
	}
	idx.mu.Unlock()
	if model != "" {
		s.discardBatchJob(model, true)
	}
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
		idx.batchMode = false
	}
	if modelKey == "" || modelKey == idx.activeModel {
		idx.activeModel = ""
		if idx.desiredModel == "" || idx.desiredModel == modelKey {
			idx.state = "idle"
		}
	}
	idx.mu.Unlock()

	if modelKey == "" {
		s.discardAllBatchJobs(true)
		_, err := s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings`)
		return err
	}
	s.discardBatchJob(modelKey, true)
	_, err := s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=?`, modelKey)
	return err
}

func (s *Service) discardBatchJob(modelKey string, cancelRemote bool) {
	var job batchEmbedJob
	err := s.db.QueryRow(`SELECT job_id, input_file FROM ai_search_batch_jobs WHERE model_key=?`, modelKey).Scan(&job.ID, &job.InputFile)
	_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, modelKey)
	if err == nil && cancelRemote && job.ID != "" {
		if prov, _, pErr := s.providerFor(modelKey); pErr == nil {
			if be, ok := prov.(batchEmbedder); ok && be.supportsBatchEmbed() {
				go func() {
					_ = be.cancelEmbedBatch(context.Background(), job)
				}()
			}
		}
	}
}

func (s *Service) discardAllBatchJobs(cancelRemote bool) {
	rows, err := s.db.Query(`SELECT model_key FROM ai_search_batch_jobs`)
	if err != nil {
		return
	}
	var models []string
	for rows.Next() {
		var m string
		if rows.Scan(&m) == nil {
			models = append(models, m)
		}
	}
	rows.Close()
	for _, m := range models {
		s.discardBatchJob(m, cancelRemote)
	}
}

// StartSearchIndexer runs the background semantic embedding indexer until ctx ends.
func (s *Service) StartSearchIndexer(ctx context.Context) {
	events, stop := s.changed()
	defer stop()

	var pdfEvents <-chan struct{}
	if watcher, ok := s.docs.(pdfIndexWatcher); ok {
		var stopPDF func()
		pdfEvents, stopPDF = watcher.WatchPDFIndex()
		defer stopPDF()
	}

	// Run initial pass if a semantic model is already configured.
	s.runIndexPass(ctx, true)

	coalesceAndRun := func() bool {
		timer := time.NewTimer(1500 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return false
		case <-s.closing:
			timer.Stop()
			return false
		case <-s.indexer.wake:
			timer.Stop()
		case <-timer.C:
		}
		s.runIndexPass(ctx, true)
		return true
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-s.closing:
			return
		case <-s.indexer.wake:
			s.runIndexPass(ctx, true)
		case <-events:
			if !coalesceAndRun() {
				return
			}
		case <-pdfEvents:
			if !coalesceAndRun() {
				return
			}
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
	asyncMin := idx.asyncMinChunks
	asyncFiles := idx.asyncMinFiles
	if model == "" || idx.paused {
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
		idx.batchMode = false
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

	// 1. If an async batch job for this model was left running (e.g. across a server
	// restart), finish polling and saving it before deciding what still needs indexing.
	if be, ok := prov.(batchEmbedder); ok && be.supportsBatchEmbed() {
		if err := s.resumePendingBatchJob(runCtx, model, be); err != nil {
			if runCtx.Err() != nil {
				return
			}
			idx.mu.Lock()
			if idx.desiredModel == model {
				idx.state = "error"
				idx.lastError = "Batch embedding failed: " + err.Error()
			}
			idx.mu.Unlock()
			return
		}
	}

	isLocal := false
	if oa, ok := prov.(*openAI); ok {
		isLocal = oa.local
	}

	type docJob struct {
		id      string
		path    string
		hash    string
		isAsset bool
		isPDF   bool
	}

	entries, _ := s.docs.Tree()
	pdfStore, _ := s.docs.(pdfTextStore)
	docStore, _ := s.docs.(docTextStore)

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
		case e.Kind == vault.KindAsset && e.Hash != "" && docStore != nil && (vault.IsPDF(e.Path) || vault.IsIndexedDocument(e.Path)):
			if _, sections, isPDF, ok := docStore.DocumentSections(e.ID); ok && len(sections) > 0 {
				jobs = append(jobs, docJob{id: e.ID, path: e.Path, hash: e.Hash, isAsset: true, isPDF: isPDF})
				activeIDs[e.ID] = true
			}
		case e.Kind == vault.KindAsset && vault.IsPDF(e.Path) && e.Hash != "" && pdfStore != nil:
			if _, pages, ok := pdfStore.PDFPages(e.ID); ok && len(pages) > 0 {
				jobs = append(jobs, docJob{id: e.ID, path: e.Path, hash: e.Hash, isAsset: true, isPDF: true})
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
			idx.batchMode = false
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
	idx.batchMode = false
	idx.indexedFiles = upToDate
	idx.totalFiles = len(jobs)
	idx.lastError = ""
	idx.mu.Unlock()

	// Chunk all pending documents up front so we can batch across files.
	done := upToDate
	prepared := make([]preparedDoc, 0, len(todo))
	totalChunks := 0
	for _, j := range todo {
		if runCtx.Err() != nil {
			return
		}
		var chunks []searchChunk
		if j.isAsset {
			var (
				title    string
				sections []string
				ok       bool
			)
			if docStore != nil {
				title, sections, _, ok = docStore.DocumentSections(j.id)
			} else if pdfStore != nil {
				title, sections, ok = pdfStore.PDFPages(j.id)
			}
			if !ok {
				continue
			}
			chunks = chunkDocument(j.path, title, sections, j.isPDF)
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
		prepared = append(prepared, preparedDoc{id: j.id, hash: j.hash, chunks: chunks})
		totalChunks += len(chunks)
	}

	useE5 := isE5Model(rawModel)

	if len(prepared) > 0 {
		// Use the asynchronous 50%-off Batch API when the provider supports it and the
		// workload spans multiple files with enough chunks (bulk indexing / re-index),
		// never holding up incremental single-note edits.
		usedAsync := false
		if be, ok := prov.(batchEmbedder); ok && be.supportsBatchEmbed() && len(prepared) >= asyncFiles && totalChunks >= asyncMin {
			fallback, err := s.runAsyncBatchPass(runCtx, model, rawModel, be, prepared, done, len(jobs), useE5)
			if err != nil {
				if runCtx.Err() != nil {
					return
				}
				idx.mu.Lock()
				if idx.desiredModel == model {
					idx.state = "error"
					idx.batchMode = false
					idx.lastError = "Batch embedding failed: " + err.Error()
				}
				idx.mu.Unlock()
				return
			}
			usedAsync = !fallback
		}

		// Fast cross-file synchronous batching for incremental edits, local models,
		// providers without an async Batch API, or when the batch API endpoint is unsupported.
		if !usedAsync {
			if err := s.runSyncBatchPass(runCtx, model, rawModel, prov, prepared, done, useE5, isLocal, pace); err != nil {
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
		}
	}

	idx.mu.Lock()
	if idx.desiredModel == model {
		idx.activeModel = model
		idx.state = "ready"
		idx.batchMode = false
		idx.indexedFiles = len(jobs)
		idx.totalFiles = len(jobs)
		idx.lastError = ""
	}
	idx.mu.Unlock()
}

// runSyncBatchPass packs chunks across multiple files into batched POST /embeddings
// (or Gemini :batchEmbedContents) calls and commits completed files per batch.
func (s *Service) runSyncBatchPass(
	ctx context.Context,
	model, rawModel string,
	prov provider,
	docs []preparedDoc,
	done int,
	useE5, isLocal, pace bool,
) error {
	maxChunks := syncBatchMaxChunksRemote
	maxRunes := syncBatchMaxRunesRemote
	batchDelay := 20 * time.Millisecond
	if isLocal {
		maxChunks = syncBatchMaxChunksLocal
		maxRunes = syncBatchMaxRunesLocal
		batchDelay = 120 * time.Millisecond
	}

	type pendingItem struct {
		docIdx   int
		chunkIdx int
		text     string
		runes    int
	}
	all := make([]pendingItem, 0, len(docs)*2)
	docVecs := make([][][]float32, len(docs))
	docRemaining := make([]int, len(docs))
	for di, d := range docs {
		docVecs[di] = make([][]float32, len(d.chunks))
		docRemaining[di] = len(d.chunks)
		for ci, ch := range d.chunks {
			txt := ch.text
			if useE5 {
				txt = "passage: " + txt
			}
			all = append(all, pendingItem{
				docIdx:   di,
				chunkIdx: ci,
				text:     txt,
				runes:    utf8.RuneCountInString(txt),
			})
		}
	}

	for start := 0; start < len(all); {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if pace {
			s.waitForQuietRuns(ctx)
			if ctx.Err() != nil {
				return ctx.Err()
			}
		}

		end := start
		batchRunes := 0
		for end < len(all) && end-start < maxChunks {
			if end > start && batchRunes+all[end].runes > maxRunes {
				break
			}
			batchRunes += all[end].runes
			end++
		}

		inputs := make([]string, end-start)
		for i, item := range all[start:end] {
			inputs[i] = item.text
		}

		vecs, err := prov.embed(ctx, rawModel, inputs, embedDocument)
		if err != nil {
			return err
		}

		var completedDocs []int
		for i, item := range all[start:end] {
			docVecs[item.docIdx][item.chunkIdx] = vecs[i]
			docRemaining[item.docIdx]--
			if docRemaining[item.docIdx] == 0 {
				completedDocs = append(completedDocs, item.docIdx)
			}
		}

		if len(completedDocs) > 0 {
			if err := s.saveDocEmbeddings(ctx, model, docs, docVecs, completedDocs); err != nil {
				return err
			}
			for _, di := range completedDocs {
				docVecs[di] = nil // release memory as soon as committed
			}
			done += len(completedDocs)
			s.indexer.mu.Lock()
			s.indexer.indexedFiles = done
			s.indexer.mu.Unlock()
		}

		start = end
		if pace && start < len(all) {
			timer := time.NewTimer(batchDelay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
		}
	}
	return nil
}

func (s *Service) saveDocEmbeddings(ctx context.Context, model string, docs []preparedDoc, docVecs [][][]float32, completed []int) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	delStmt, err := tx.PrepareContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=? AND entry_id=?`)
	if err != nil {
		tx.Rollback()
		return err
	}
	insStmt, err := tx.PrepareContext(ctx,
		`INSERT INTO ai_search_embeddings(model_key, entry_id, chunk_idx, content_hash, page, from_off, excerpt, dims, vec) VALUES (?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		delStmt.Close()
		tx.Rollback()
		return err
	}
	for _, di := range completed {
		d := docs[di]
		if _, err := delStmt.ExecContext(ctx, model, d.id); err != nil {
			insStmt.Close()
			delStmt.Close()
			tx.Rollback()
			return err
		}
		for ci, ch := range d.chunks {
			vec := docVecs[di][ci]
			if _, err := insStmt.ExecContext(ctx, model, d.id, ci, d.hash, ch.page, ch.fromOff, ch.excerpt, len(vec), encodeVec(vec)); err != nil {
				insStmt.Close()
				delStmt.Close()
				tx.Rollback()
				return err
			}
		}
	}
	insStmt.Close()
	delStmt.Close()
	return tx.Commit()
}

// runAsyncBatchPass submits chunks in one or more asynchronous 50%-off batch jobs,
// persisting each in-flight job to SQLite so a server restart can resume polling without
// re-submitting. Returns fallback=true if the provider endpoint does not implement the Batch API.
func (s *Service) runAsyncBatchPass(
	ctx context.Context,
	model, rawModel string,
	be batchEmbedder,
	docs []preparedDoc,
	done, totalFiles int,
	useE5 bool,
) (fallback bool, err error) {
	maxItems := max(be.maxAsyncBatchItems(), 1)

	// Group whole documents into async batch slices so every completed batch commits
	// complete files atomically.
	for startDoc := 0; startDoc < len(docs); {
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		var inputs []string
		var manifest []batchChunkMeta
		endDoc := startDoc
		for endDoc < len(docs) {
			d := docs[endDoc]
			if endDoc > startDoc && len(inputs)+len(d.chunks) > maxItems {
				break
			}
			for ci, ch := range d.chunks {
				txt := ch.text
				if useE5 {
					txt = "passage: " + txt
				}
				inputs = append(inputs, txt)
				manifest = append(manifest, batchChunkMeta{
					EntryID:     d.id,
					ContentHash: d.hash,
					ChunkIdx:    ci,
					Page:        ch.page,
					FromOff:     ch.fromOff,
					Excerpt:     ch.excerpt,
				})
			}
			endDoc++
		}

		s.indexer.mu.Lock()
		s.indexer.batchMode = true
		s.indexer.totalFiles = totalFiles
		s.indexer.indexedFiles = done
		s.indexer.mu.Unlock()

		job, err := be.startEmbedBatch(ctx, rawModel, inputs)
		if err != nil {
			if startDoc == 0 && isBatchUnsupported(err) {
				s.indexer.mu.Lock()
				s.indexer.batchMode = false
				s.indexer.mu.Unlock()
				return true, nil
			}
			return false, err
		}

		if err := s.persistBatchJob(ctx, model, job, manifest); err != nil {
			return false, err
		}

		if err := s.awaitAndCommitBatchJob(ctx, model, be, job, manifest, done, endDoc-startDoc); err != nil {
			return false, err
		}

		done += endDoc - startDoc
		s.indexer.mu.Lock()
		s.indexer.indexedFiles = done
		s.indexer.mu.Unlock()
		startDoc = endDoc
	}
	return false, nil
}

func (s *Service) persistBatchJob(ctx context.Context, model string, job batchEmbedJob, manifest []batchChunkMeta) error {
	raw, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO ai_search_batch_jobs(model_key, job_id, input_file, manifest, created_at) VALUES (?,?,?,?,?)
		 ON CONFLICT(model_key) DO UPDATE SET job_id=excluded.job_id, input_file=excluded.input_file, manifest=excluded.manifest, created_at=excluded.created_at`,
		model, job.ID, job.InputFile, raw, time.Now().UnixMilli(),
	)
	return err
}

func (s *Service) resumePendingBatchJob(ctx context.Context, model string, be batchEmbedder) error {
	var job batchEmbedJob
	var raw []byte
	err := s.db.QueryRowContext(ctx, `SELECT job_id, input_file, manifest FROM ai_search_batch_jobs WHERE model_key=?`, model).Scan(&job.ID, &job.InputFile, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var manifest []batchChunkMeta
	if json.Unmarshal(raw, &manifest) != nil || len(manifest) == 0 {
		_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, model)
		return nil
	}

	batchFiles := make(map[string]bool)
	for _, m := range manifest {
		batchFiles[m.EntryID] = true
	}
	s.indexer.mu.Lock()
	if s.indexer.desiredModel == model {
		s.indexer.state = "indexing"
		s.indexer.batchMode = true
		s.indexer.totalFiles = max(s.indexer.totalFiles, len(batchFiles))
	}
	s.indexer.mu.Unlock()

	return s.awaitAndCommitBatchJob(ctx, model, be, job, manifest, 0, len(batchFiles))
}

func (s *Service) awaitAndCommitBatchJob(
	ctx context.Context,
	model string,
	be batchEmbedder,
	job batchEmbedJob,
	manifest []batchChunkMeta,
	baseDone, batchFileCount int,
) error {
	s.indexer.mu.Lock()
	pollEvery := s.indexer.batchPollInterval
	s.indexer.mu.Unlock()
	if pollEvery <= 0 {
		pollEvery = defaultBatchPollInterval
	}

	for {
		if ctx.Err() != nil {
			// Context ended (shutdown or cancellation). Do not delete the DB row here:
			// explicit CancelSearchReindex/ClearSearchIndex deletes it, whereas a server
			// restart preserves it so polling resumes automatically on boot.
			return ctx.Err()
		}

		st, err := be.pollEmbedBatch(ctx, job, len(manifest))
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			// Transient network/5xx/408/429 poll errors retry on the next tick.
			if se, ok := errors.AsType[statusError](err); ok && se.code >= 400 && se.code < 500 && se.code != http.StatusTooManyRequests && se.code != http.StatusRequestTimeout {
				_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, model)
				return err
			}
		} else {
			if st.Total > 0 && st.Completed > 0 && batchFileCount > 0 {
				approx := baseDone + (st.Completed*batchFileCount)/st.Total
				s.indexer.mu.Lock()
				if approx > s.indexer.indexedFiles && approx <= baseDone+batchFileCount {
					s.indexer.indexedFiles = approx
				}
				s.indexer.mu.Unlock()
			}
			switch st.State {
			case "succeeded":
				vecs := st.Vectors
				if len(vecs) == 0 {
					var dlErr error
					for attempt := range 3 {
						vecs, dlErr = be.downloadEmbedBatch(ctx, st.OutputFile, len(manifest))
						if dlErr == nil || ctx.Err() != nil || !isTransientBatchError(dlErr) || attempt == 2 {
							break
						}
						timer := time.NewTimer(pollEvery)
						select {
						case <-ctx.Done():
							timer.Stop()
							return ctx.Err()
						case <-timer.C:
						}
					}
					if dlErr != nil {
						if ctx.Err() == nil {
							_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, model)
						}
						return dlErr
					}
				}
				if err := s.commitBatchVectors(ctx, model, manifest, vecs); err != nil {
					if ctx.Err() == nil {
						_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, model)
					}
					return err
				}
				_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, model)
				return nil
			case "failed":
				_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, model)
				msg := st.Error
				if msg == "" {
					msg = "batch job failed"
				}
				return errors.New(msg)
			case "cancelled":
				_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, model)
				return context.Canceled
			}
		}

		timer := time.NewTimer(pollEvery)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

func isTransientBatchError(err error) bool {
	if errors.Is(err, errProvider) {
		return true
	}
	if se, ok := errors.AsType[statusError](err); ok {
		return se.code == http.StatusRequestTimeout || se.code == http.StatusTooManyRequests || se.code >= 500
	}
	return false
}

func (s *Service) commitBatchVectors(ctx context.Context, model string, manifest []batchChunkMeta, vecs [][]float32) error {
	if len(vecs) != len(manifest) {
		return errors.New("batch embedding count mismatch")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	delStmt, err := tx.PrepareContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=? AND entry_id=?`)
	if err != nil {
		tx.Rollback()
		return err
	}
	insStmt, err := tx.PrepareContext(ctx,
		`INSERT INTO ai_search_embeddings(model_key, entry_id, chunk_idx, content_hash, page, from_off, excerpt, dims, vec) VALUES (?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		delStmt.Close()
		tx.Rollback()
		return err
	}
	cleared := make(map[string]bool)
	for i, m := range manifest {
		if !cleared[m.EntryID] {
			if _, err := delStmt.ExecContext(ctx, model, m.EntryID); err != nil {
				insStmt.Close()
				delStmt.Close()
				tx.Rollback()
				return err
			}
			cleared[m.EntryID] = true
		}
		vec := vecs[i]
		if _, err := insStmt.ExecContext(ctx, model, m.EntryID, m.ChunkIdx, m.ContentHash, m.Page, m.FromOff, m.Excerpt, len(vec), encodeVec(vec)); err != nil {
			insStmt.Close()
			delStmt.Close()
			tx.Rollback()
			return err
		}
	}
	insStmt.Close()
	delStmt.Close()
	return tx.Commit()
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
		BatchMode:    idx.batchMode,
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

// SemanticSearch finds conceptually related notes and indexed PDFs using stored vector
// embeddings. Returns nil/empty when semantic search is off, unready, or unreachable.
func (s *Service) SemanticSearch(ctx context.Context, query, folder string) []vault.Hit {
	query = strings.TrimSpace(query)
	if query == "" {
		return []vault.Hit{}
	}
	idx := s.indexer
	idx.mu.Lock()
	model := idx.activeModel
	idx.mu.Unlock()
	if model == "" {
		return []vault.Hit{}
	}
	prov, rawModel, err := s.providerFor(model)
	if err != nil {
		return []vault.Hit{}
	}

	qVec, err := s.embedQuery(ctx, model, prov, rawModel, query)
	if err != nil || len(qVec) == 0 {
		return []vault.Hit{}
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
		return []vault.Hit{}
	}

	rows, err := s.db.QueryContext(ctx,
		`SELECT entry_id, page, from_off, excerpt, dims, vec FROM ai_search_embeddings WHERE model_key=?`, model)
	if err != nil {
		return []vault.Hit{}
	}
	defer rows.Close()

	bestByEntry := make(map[string]semanticCandidate)
	for rows.Next() {
		if ctx.Err() != nil {
			return []vault.Hit{}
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
		return []vault.Hit{}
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

	out := make([]vault.Hit, len(semList))
	for i, c := range semList {
		out[i] = c.hit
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
	vecs, err := prov.embed(qCtx, rawModel, []string{input}, embedQuery)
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

// chunkDocument splits extracted PDF pages or document sections into overlapping chunks,
// preserving 1-indexed page numbers for PDFs.
func chunkDocument(docPath, docTitle string, sections []string, isPDF bool) []searchChunk {
	label := strings.TrimSpace(docTitle)
	if label == "" {
		label = strings.TrimSuffix(path.Base(docPath), path.Ext(docPath))
	}
	var chunks []searchChunk
	for i, secText := range sections {
		trimmed := strings.TrimSpace(secText)
		if trimmed == "" {
			continue
		}
		page := 0
		if isPDF {
			page = i + 1
		}
		parts := splitRunes(trimmed, chunkMaxRunes, chunkOverlapRunes)
		for _, part := range parts {
			partText := strings.TrimSpace(part.text)
			if partText == "" {
				continue
			}
			chunks = append(chunks, searchChunk{
				text:    label + "\n\n" + partText,
				page:    page,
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
	for start := 0; start < total; {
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
		start = max(start+1, end-overlap)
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
