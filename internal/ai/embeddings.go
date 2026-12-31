package ai

import (
	"cmp"
	"context"
	"crypto/sha256"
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
	// A note is embedded once nobody has changed it for a while. One that somebody keeps
	// changing doesn't wait longer than the second time.
	noteRest     = 30 * time.Second
	noteRestMost = 5 * time.Minute
	// After an error that can pass by itself, the next try comes later each time.
	indexRetry     = time.Minute
	indexRetryMost = 30 * time.Minute
)

// docTextStore is the optional interface on *vault.Store with the extracted text of PDFs
// and rich documents (.docx, .xlsx, .pptx, .epub, .ipynb), and the counts of the offline
// lexical index.
type docTextStore interface {
	DocumentSections(id string) (title string, sections []string, isPDF bool, ok bool)
	SearchStats() vault.SearchIndexStats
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
	// vecs has one for each chunk, once they are there. It is empty and not nil for a text
	// that the provider refused.
	vecs [][]float32
}

// embeddedFile tells which texts the stored vectors of a file belong to.
type embeddedFile struct {
	hash    string // of the file's content, as it is stored with the vectors
	chunks  [][sha256.Size]byte
	refused map[[sha256.Size]byte]bool // by the provider, so they have no vectors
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

var errEmbedder = errors.New("Selected embedding provider is unavailable.")

type searchIndexer struct {
	mu                sync.Mutex
	desiredModel      string
	activeModel       string
	state             string // "idle" | "indexing" | "ready" | "paused" | "error"
	batchMode         bool
	paused            bool // until the owner goes on or picks a model, also after a restart
	failures          int  // in a row, of those that can pass by themselves
	indexedFiles      int
	totalFiles        int
	lastError         string
	cancelRun         context.CancelFunc
	wake              chan struct{}
	asyncMinChunks    int
	asyncMinFiles     int
	batchPollInterval time.Duration
	// embedded has what was sent of each file since the server started, so that only the
	// changed parts of a file are sent again.
	embedded map[string]embeddedFile
	// resting has the changed notes that wait until nobody writes in them, since when.
	resting map[string]time.Time

	qMu        sync.Mutex
	queryCache []cachedQueryVec
	queryError error // of the last search, if it failed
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

// due sets the status for a pass that is about to start, so that the answer to the
// owner's click shows it already. The caller holds idx.mu, and wakes the indexer after.
func (idx *searchIndexer) due() {
	idx.state = "indexing"
	idx.batchMode = false
	idx.indexedFiles = 0
	idx.totalFiles = 0
	idx.lastError = ""
}

// report sets the status from inside a pass. It does nothing after a cancel: whoever
// canceled the pass has set the status already.
func (idx *searchIndexer) report(ctx context.Context, set func()) {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if ctx.Err() == nil {
		set()
	}
}

func (idx *searchIndexer) fail(ctx context.Context, message string) {
	idx.report(ctx, func() {
		idx.state = "error"
		idx.batchMode = false
		idx.lastError = message
	})
}

// retryIn is when to try again after this error, or 0 when that is up to the owner.
func (idx *searchIndexer) retryIn(err error) time.Duration {
	if !isTransient(err) {
		return 0
	}
	idx.mu.Lock()
	wait := min(indexRetry<<min(idx.failures, 10), indexRetryMost)
	idx.failures++
	idx.mu.Unlock()
	if se, ok := errors.AsType[statusError](err); ok {
		wait = max(wait, se.wait)
	}
	return wait
}

// setDesiredEmbeddingModel updates the target semantic embedding model without blocking.
// If the new model already has cached vectors, it activates immediately; otherwise
// the previous activeModel stays live while the new model indexes in the background.
// With paused, it indexes nothing until the owner goes on. The model that is set already
// changes nothing, so that saving another setting doesn't end a pause.
func (s *Service) setDesiredEmbeddingModel(model string, paused bool) {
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
	if !changed {
		idx.mu.Unlock()
		return
	}
	idx.paused = paused
	idx.failures = 0
	idx.embedded = nil
	if idx.cancelRun != nil {
		idx.cancelRun()
		idx.cancelRun = nil
	}
	// If this model already has cached embeddings in SQLite, activate it immediately
	// so reverting to a previously tested model is instant.
	if s.cachedChunkCount(model) > 0 {
		idx.activeModel = model
	}
	idx.due()
	if paused {
		idx.state = "paused"
	}
	idx.mu.Unlock()
	idx.qMu.Lock()
	idx.queryError = nil
	idx.qMu.Unlock()
	if prevDesired != "" {
		s.discardBatchJob(prevDesired, true)
	}
	if !paused {
		idx.notify()
	}
}

// savePause keeps a pause for the next start. The caller holds s.saving.
func (s *Service) savePause(paused bool) error {
	_, err := s.db.Exec(`UPDATE ai_search_settings SET semantic_paused=? WHERE singleton=1`, paused)
	return err
}

// ReindexSearch triggers a background indexing pass for the configured semantic model,
// which goes on where the last one stopped.
// When force is true, existing vectors for that model are cleared so every file is re-embedded.
func (s *Service) ReindexSearch(ctx context.Context, force bool) error {
	s.saving.Lock()
	defer s.saving.Unlock()
	idx := s.indexer
	idx.mu.Lock()
	model := idx.desiredModel
	if idx.cancelRun != nil {
		idx.cancelRun()
		idx.cancelRun = nil
	}
	idx.paused = false
	idx.failures = 0
	if model == "" {
		idx.mu.Unlock()
		return nil
	}
	if force {
		idx.embedded = nil
		if idx.activeModel == model {
			idx.activeModel = ""
		}
	}
	idx.due()
	idx.mu.Unlock()
	defer idx.notify()
	if force {
		s.discardBatchJob(model, true)
		if _, err := s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=?`, model); err != nil {
			return err
		}
	}
	return s.savePause(false)
}

// CancelSearchReindex stops any in-progress background embedding pass, cancels
// any remote async batch job, and pauses automatic indexing until the owner
// explicitly re-indexes or picks a new model.
func (s *Service) CancelSearchReindex() error {
	s.saving.Lock()
	defer s.saving.Unlock()
	idx := s.indexer
	idx.mu.Lock()
	model := idx.desiredModel
	if idx.cancelRun != nil {
		idx.cancelRun()
		idx.cancelRun = nil
	}
	if model == "" {
		idx.mu.Unlock()
		return nil
	}
	idx.pause()
	idx.mu.Unlock()
	s.discardBatchJob(model, true)
	return s.savePause(true)
}

// pause stops all indexing that the owner has not asked for. The caller holds idx.mu.
func (idx *searchIndexer) pause() {
	idx.paused = true
	idx.state = "paused"
	idx.batchMode = false
	idx.lastError = ""
}

// ClearSearchIndex deletes stored derived embeddings for modelKey (or all models if empty).
// Those of the chosen model stay away until the owner indexes again: the next change of a
// note must not send everything once more.
func (s *Service) ClearSearchIndex(ctx context.Context, modelKey string) error {
	s.saving.Lock()
	defer s.saving.Unlock()
	modelKey = strings.TrimSpace(modelKey)
	idx := s.indexer
	idx.mu.Lock()
	paused := idx.desiredModel != "" && (modelKey == "" || modelKey == idx.desiredModel)
	if paused {
		if idx.cancelRun != nil {
			idx.cancelRun()
			idx.cancelRun = nil
		}
		idx.pause()
	}
	if modelKey == "" || modelKey == idx.activeModel {
		idx.activeModel = ""
	}
	idx.mu.Unlock()
	if paused {
		if err := s.savePause(true); err != nil {
			return err
		}
	}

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

	var again <-chan time.Time // for what the last pass left for later
	pass := func(rest bool) {
		again = nil
		if wait := s.runIndexPass(ctx, true, rest); wait > 0 {
			again = time.After(wait)
		}
	}
	// Run initial pass if a semantic model is already configured.
	pass(false)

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
			pass(false)
		case <-timer.C:
			pass(true)
		}
		return true
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-s.closing:
			return
		case <-s.indexer.wake:
			pass(false)
		case <-again:
			pass(true)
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
	s.runIndexPass(ctx, false, false)
}

// runIndexPass brings the index up to date. With rest, it leaves out the notes that
// somebody is still writing in, and answers when to come back for them.
func (s *Service) runIndexPass(parent context.Context, pace, rest bool) (again time.Duration) {
	idx := s.indexer
	idx.mu.Lock()
	model := idx.desiredModel
	asyncMin := idx.asyncMinChunks
	asyncFiles := idx.asyncMinFiles
	if model == "" || idx.paused {
		idx.mu.Unlock()
		return 0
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

	failed := func(what string, err error) time.Duration {
		idx.fail(runCtx, what+": "+err.Error())
		if _, ended := errors.AsType[endedBatchError](err); ended {
			s.pauseAfterError(runCtx)
		}
		if retry := idx.retryIn(err); retry > 0 && (again == 0 || retry < again) {
			return retry
		}
		return again
	}

	prov, rawModel, err := s.providerFor(model)
	if err != nil {
		idx.fail(runCtx, errEmbedder.Error())
		return 0
	}

	// 1. If an async batch job for this model was left running (e.g. across a server
	// restart), finish polling and saving it before deciding what still needs indexing.
	if be, ok := prov.(batchEmbedder); ok && be.supportsBatchEmbed() {
		if err := s.resumePendingBatchJob(runCtx, model, be); err != nil {
			return failed("Batch embedding failed", err)
		}
	}

	isLocal := false
	if oa, ok := prov.(*openAI); ok {
		isLocal = oa.local
	}

	type docJob struct {
		id       string
		path     string
		hash     string
		editedAt time.Time
		isAsset  bool
	}

	entries, _ := s.docs.Tree()
	docStore, _ := s.docs.(docTextStore)

	var jobs []docJob
	activeIDs := make(map[string]bool)
	for _, e := range entries {
		if e.Deleted {
			continue
		}
		switch {
		case e.Kind == vault.KindNote && e.Hash != "":
			jobs = append(jobs, docJob{id: e.ID, path: e.Path, hash: e.Hash, editedAt: e.EditedAt})
			activeIDs[e.ID] = true
		case e.Kind == vault.KindAsset && e.Hash != "" && docStore != nil && (vault.IsPDF(e.Path) || vault.IsIndexedDocument(e.Path)):
			if _, sections, _, ok := docStore.DocumentSections(e.ID); ok && len(sections) > 0 {
				jobs = append(jobs, docJob{id: e.ID, path: e.Path, hash: e.Hash, isAsset: true})
				activeIDs[e.ID] = true
			}
		}
	}

	// Read existing content hashes for this model.
	existing := make(map[string]string)
	rows, err := s.db.QueryContext(runCtx, `SELECT DISTINCT entry_id, content_hash FROM ai_search_embeddings WHERE model_key=?`, model)
	if err != nil {
		idx.fail(runCtx, "Could not read the stored embeddings.")
		return again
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
	idx.mu.Lock()
	since, resting := idx.resting, make(map[string]time.Time)
	refused := make(map[string]string) // files of which nothing is stored
	for id, file := range idx.embedded {
		if !activeIDs[id] {
			delete(idx.embedded, id)
			continue
		}
		if len(file.refused) > 0 && existing[id] == "" {
			refused[id] = file.hash
		}
	}
	idx.mu.Unlock()
	now := time.Now()
	for _, j := range jobs {
		if existing[j.id] == j.hash || refused[j.id] == j.hash {
			upToDate++
			continue
		}
		if rest && !j.isAsset {
			first, waits := since[j.id]
			if !waits {
				first = now
			}
			if left := min(noteRest-now.Sub(j.editedAt), noteRestMost-now.Sub(first)); left > 0 {
				resting[j.id] = first
				if again == 0 || left < again {
					again = left
				}
				continue
			}
		}
		todo = append(todo, j)
	}
	idx.mu.Lock()
	idx.resting = resting
	idx.mu.Unlock()

	finish := func() {
		idx.report(runCtx, func() {
			idx.activeModel = model
			idx.state = "ready"
			idx.batchMode = false
			idx.indexedFiles = len(jobs) - len(resting)
			idx.totalFiles = len(jobs)
			idx.lastError = ""
			idx.failures = 0
		})
	}
	if len(todo) == 0 {
		finish()
		return again
	}

	idx.report(runCtx, func() {
		idx.due()
		idx.indexedFiles = upToDate
		idx.totalFiles = len(jobs)
	})

	// Chunk all pending documents up front so we can batch across files.
	done := upToDate
	prepared := make([]preparedDoc, 0, len(todo))
	var changed []preparedDoc // with vectors of the parts that stayed the same
	totalChunks := 0
	for _, j := range todo {
		if runCtx.Err() != nil {
			return again
		}
		var chunks []searchChunk
		if j.isAsset {
			title, sections, isPDF, ok := docStore.DocumentSections(j.id)
			if !ok {
				continue
			}
			chunks = chunkDocument(j.path, title, sections, isPDF)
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
		d := preparedDoc{id: j.id, hash: j.hash, chunks: chunks, vecs: make([][]float32, len(chunks))}
		if s.reuseVectors(runCtx, model, &d) {
			changed = append(changed, d)
			continue
		}
		prepared = append(prepared, d)
		totalChunks += len(chunks)
	}

	useE5 := isE5Model(rawModel)

	if len(prepared)+len(changed) > 0 {
		// Use the asynchronous 50%-off Batch API when the provider supports it and the
		// workload spans multiple files with enough chunks (bulk indexing / re-index).
		// What changes meanwhile waits until the job is over.
		if be, ok := prov.(batchEmbedder); ok && be.supportsBatchEmbed() && len(prepared) >= asyncFiles && totalChunks >= asyncMin {
			rest, err := s.runAsyncBatchPass(runCtx, model, rawModel, be, prepared, done, len(jobs), useE5)
			if err != nil {
				return failed("Batch embedding failed", err)
			}
			done += len(prepared) - len(rest)
			prepared = rest
		}
		prepared = append(prepared, changed...)

		// Fast cross-file synchronous batching for incremental edits, local models,
		// providers without an async Batch API, and for what a batch did not embed.
		if len(prepared) > 0 {
			if err := s.runSyncBatchPass(runCtx, model, rawModel, prov, prepared, done, useE5, isLocal, pace); err != nil {
				return failed("Embedding failed", err)
			}
		}
	}

	finish()
	return again
}

// reuseVectors fills in the stored vectors of the chunks that did not change since the
// file was embedded, and tells whether there are any.
func (s *Service) reuseVectors(ctx context.Context, model string, d *preparedDoc) bool {
	s.indexer.mu.Lock()
	known, ok := s.indexer.embedded[d.id]
	s.indexer.mu.Unlock()
	if !ok {
		return false
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT chunk_idx, vec FROM ai_search_embeddings WHERE model_key=? AND entry_id=? AND content_hash=?`, model, d.id, known.hash)
	if err != nil {
		return false
	}
	defer rows.Close()
	stored := make(map[[sha256.Size]byte][]float32)
	for rows.Next() {
		var i int
		var blob []byte
		if rows.Scan(&i, &blob) == nil && i < len(known.chunks) {
			stored[known.chunks[i]] = decodeVec(blob)
		}
	}
	found := false
	for i, ch := range d.chunks {
		sum := sha256.Sum256([]byte(ch.text))
		if known.refused[sum] {
			d.vecs[i], found = []float32{}, true
		} else if vec := stored[sum]; vec != nil {
			d.vecs[i], found = vec, true
		}
	}
	return found
}

// remember keeps what was sent of these files, whose vectors are stored now.
func (idx *searchIndexer) remember(ctx context.Context, docs []preparedDoc) {
	idx.report(ctx, func() {
		if idx.embedded == nil {
			idx.embedded = make(map[string]embeddedFile)
		}
		for _, d := range docs {
			file := embeddedFile{hash: d.hash, chunks: make([][sha256.Size]byte, len(d.chunks)), refused: make(map[[sha256.Size]byte]bool)}
			for i, ch := range d.chunks {
				file.chunks[i] = sha256.Sum256([]byte(ch.text))
				if d.vecs[i] != nil && len(d.vecs[i]) == 0 {
					file.refused[file.chunks[i]] = true
				}
			}
			idx.embedded[d.id] = file
		}
	})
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
	docRemaining := make([]int, len(docs))
	var completed []preparedDoc // whose chunks all have a vector, and are not stored yet
	for di, d := range docs {
		for ci, ch := range d.chunks {
			if d.vecs[ci] != nil {
				continue
			}
			docRemaining[di]++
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
		if docRemaining[di] == 0 {
			completed = append(completed, d)
		}
	}
	store := func() error {
		if len(completed) == 0 {
			return nil
		}
		if err := s.saveEmbeddings(ctx, model, completed); err != nil {
			return err
		}
		s.indexer.remember(ctx, completed)
		done += len(completed)
		completed = nil
		s.indexer.mu.Lock()
		s.indexer.indexedFiles = done
		s.indexer.mu.Unlock()
		return nil
	}
	if err := store(); err != nil {
		return err
	}

	works := false // the provider has embedded something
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

		vecs, err := embedAccepted(ctx, prov, rawModel, inputs, &works)
		if err != nil {
			return err
		}

		for i, item := range all[start:end] {
			d := &docs[item.docIdx]
			d.vecs[item.chunkIdx] = vecs[i]
			docRemaining[item.docIdx]--
			if docRemaining[item.docIdx] == 0 {
				completed = append(completed, *d)
				d.vecs = nil // release memory as soon as committed
			}
		}

		if err := store(); err != nil {
			return err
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

// embedAccepted embeds these texts. Those that the provider refuses, for example because
// they are too long for the model, get an empty vector, so that they don't keep all others
// out of the index. If it refuses everything, that is an error.
func embedAccepted(ctx context.Context, prov provider, rawModel string, inputs []string, works *bool) ([][]float32, error) {
	vecs, err := prov.embed(ctx, rawModel, inputs, embedDocument)
	if err == nil {
		*works = true
		return vecs, nil
	}
	if !refusesText(err) {
		return nil, err
	}
	if len(inputs) > 1 {
		half := len(inputs) / 2
		first, err := embedAccepted(ctx, prov, rawModel, inputs[:half], works)
		if err != nil {
			return nil, err
		}
		second, err := embedAccepted(ctx, prov, rawModel, inputs[half:], works)
		return append(first, second...), err
	}
	if !*works {
		if _, err := prov.embed(ctx, rawModel, []string{"Folio"}, embedDocument); err != nil {
			return nil, err
		}
		*works = true
	}
	return [][]float32{{}}, nil
}

// refusesText tells whether the texts of a request can be the reason for this error.
func refusesText(err error) bool {
	if errors.Is(err, errTooLong) {
		return true
	}
	se, ok := errors.AsType[statusError](err)
	return ok && slices.Contains([]int{http.StatusBadRequest, http.StatusRequestEntityTooLarge, http.StatusUnprocessableEntity}, se.code)
}

// saveEmbeddings replaces what is stored of these files, all of them or none.
func (s *Service) saveEmbeddings(ctx context.Context, model string, docs []preparedDoc) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	insert, err := tx.PrepareContext(ctx,
		`INSERT INTO ai_search_embeddings(model_key, entry_id, chunk_idx, content_hash, page, from_off, excerpt, dims, vec) VALUES (?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer insert.Close()
	for _, d := range docs {
		if _, err := tx.ExecContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=? AND entry_id=?`, model, d.id); err != nil {
			return err
		}
		for i, ch := range d.chunks {
			vec := d.vecs[i]
			if len(vec) == 0 {
				continue
			}
			if _, err := insert.ExecContext(ctx, model, d.id, i, d.hash, ch.page, ch.fromOff, ch.excerpt, len(vec), encodeVec(vec)); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

// runAsyncBatchPass submits chunks in one or more asynchronous 50%-off batch jobs,
// persisting each in-flight job to SQLite so a server restart can resume polling without
// re-submitting. Returns the files that still have no vectors: those with a text that failed, and
// all that are left if the provider refuses a job.
func (s *Service) runAsyncBatchPass(
	ctx context.Context,
	model, rawModel string,
	be batchEmbedder,
	docs []preparedDoc,
	done, totalFiles int,
	useE5 bool,
) (rest []preparedDoc, err error) {
	maxItems := max(be.maxAsyncBatchItems(), 1)

	// Group whole documents into async batch slices so every completed batch commits
	// complete files atomically.
	for startDoc := 0; startDoc < len(docs); {
		if ctx.Err() != nil {
			return nil, ctx.Err()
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
			if refusesBatches(err) {
				s.indexer.mu.Lock()
				s.indexer.batchMode = false
				s.indexer.mu.Unlock()
				return append(rest, docs[startDoc:]...), nil
			}
			return nil, err
		}

		// The job runs and is paid, so it is kept even if the pass was canceled just now.
		if err := s.persistBatchJob(context.WithoutCancel(ctx), model, job, manifest); err != nil {
			return nil, err
		}

		left, err := s.awaitAndCommitBatchJob(ctx, model, be, job, manifest, done, endDoc-startDoc)
		if err != nil {
			return nil, err
		}
		var stored []preparedDoc
		for _, d := range docs[startDoc:endDoc] {
			if left[d.id] {
				rest = append(rest, d)
			} else {
				stored = append(stored, d)
			}
		}
		s.indexer.remember(ctx, stored)

		done += len(stored)
		s.indexer.mu.Lock()
		s.indexer.indexedFiles = done
		s.indexer.mu.Unlock()
		startDoc = endDoc
	}
	return rest, nil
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

	_, err = s.awaitAndCommitBatchJob(ctx, model, be, job, manifest, 0, len(batchFiles))
	return err
}

// endedBatchError is why a job at the provider brought nothing. Another one would be paid
// again, so that is up to the owner.
type endedBatchError struct{ error }

// pauseAfterError leaves the error on the screen, and indexes no more until the owner
// tries again.
func (s *Service) pauseAfterError(ctx context.Context) {
	s.saving.Lock()
	defer s.saving.Unlock()
	s.indexer.report(ctx, func() {
		s.indexer.paused = true
		_ = s.savePause(true)
	})
}

// awaitAndCommitBatchJob waits for a job and stores its vectors. It answers which files
// have none, because the provider failed with one of their texts.
func (s *Service) awaitAndCommitBatchJob(
	ctx context.Context,
	model string,
	be batchEmbedder,
	job batchEmbedJob,
	manifest []batchChunkMeta,
	baseDone, batchFileCount int,
) (left map[string]bool, err error) {
	forget := func() {
		_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, model)
	}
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
			return nil, ctx.Err()
		}

		st, err := be.pollEmbedBatch(ctx, job, len(manifest))
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			// Transient network/5xx/408/429 poll errors retry on the next tick.
			if se, ok := errors.AsType[statusError](err); ok && se.code < 500 && !isTransient(err) {
				if se.code == http.StatusUnauthorized || se.code == http.StatusForbidden {
					return nil, err // the job is still there for a key that works
				}
				forget()
				return nil, endedBatchError{err}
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
				if len(vecs) == 0 && st.OutputFile == "" {
					vecs = make([][]float32, len(manifest)) // every text failed
				}
				if len(vecs) == 0 {
					var dlErr error
					for attempt := range 3 {
						vecs, dlErr = be.downloadEmbedBatch(ctx, st.OutputFile, len(manifest))
						if dlErr == nil || ctx.Err() != nil || !isTransient(dlErr) || attempt == 2 {
							break
						}
						timer := time.NewTimer(pollEvery)
						select {
						case <-ctx.Done():
							timer.Stop()
							return nil, ctx.Err()
						case <-timer.C:
						}
					}
					if ctx.Err() != nil {
						return nil, ctx.Err()
					}
					// The vectors are paid. After an error that can pass, the next try
					// finds the job again.
					if isTransient(dlErr) {
						return nil, dlErr
					}
					if dlErr != nil {
						forget()
						return nil, endedBatchError{dlErr}
					}
				}
				left, err := s.commitBatchVectors(ctx, model, manifest, vecs)
				if err != nil {
					return nil, err
				}
				forget()
				return left, nil
			case "failed":
				// A job that ran out of time has the vectors that were ready by then.
				if st.OutputFile != "" {
					if vecs, err := be.downloadEmbedBatch(ctx, st.OutputFile, len(manifest)); err == nil {
						_, _ = s.commitBatchVectors(ctx, model, manifest, vecs)
					}
				}
				forget()
				return nil, endedBatchError{errors.New(cmp.Or(st.Error, "batch job failed"))}
			case "cancelled":
				forget()
				return nil, endedBatchError{errors.New("the provider canceled the batch job")}
			}
		}

		timer := time.NewTimer(pollEvery)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
		}
	}
}

// isTransient tells whether the same request can work later, without the owner.
func isTransient(err error) bool {
	if errors.Is(err, errProvider) {
		return true
	}
	if se, ok := errors.AsType[statusError](err); ok {
		return se.code == http.StatusRequestTimeout || se.code == http.StatusTooManyRequests || se.code >= 500
	}
	return false
}

// commitBatchVectors stores the files that have a vector for each chunk, and answers which
// ones are left.
func (s *Service) commitBatchVectors(ctx context.Context, model string, manifest []batchChunkMeta, vecs [][]float32) (left map[string]bool, err error) {
	if len(vecs) != len(manifest) {
		return nil, errors.New("batch embedding count mismatch")
	}
	left = make(map[string]bool)
	for i, m := range manifest {
		if vecs[i] == nil {
			left[m.EntryID] = true
		}
	}
	// The chunks of a file follow each other in a manifest, in their order.
	var docs []preparedDoc
	for i, m := range manifest {
		if left[m.EntryID] {
			continue
		}
		if len(docs) == 0 || m.EntryID != docs[len(docs)-1].id {
			docs = append(docs, preparedDoc{id: m.EntryID, hash: m.ContentHash})
		}
		d := &docs[len(docs)-1]
		d.chunks = append(d.chunks, searchChunk{page: m.Page, fromOff: m.FromOff, excerpt: m.Excerpt})
		d.vecs = append(d.vecs, vecs[i])
	}
	return left, s.saveEmbeddings(ctx, model, docs)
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
	if docs, ok := s.docs.(docTextStore); ok {
		offline = docs.SearchStats()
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
	for _, file := range idx.embedded {
		if len(file.refused) > 0 {
			status.PartialFiles++
		}
	}
	idx.mu.Unlock()
	idx.qMu.Lock()
	if idx.queryError != nil && status.ActiveModel != "" {
		status.QueryError = idx.queryError.Error()
	}
	idx.qMu.Unlock()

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
// embeddings. It finds nothing when semantic search is off or unready, and answers an error
// when the provider can't be reached. The settings show the last one.
func (s *Service) SemanticSearch(ctx context.Context, query, folder string) ([]vault.Hit, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, nil
	}
	idx := s.indexer
	idx.mu.Lock()
	model := idx.activeModel
	idx.mu.Unlock()
	if model == "" {
		return nil, nil
	}
	qVec, err := s.embedQuery(ctx, model, query)
	if err != nil {
		return nil, err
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
		return nil, nil
	}

	rows, err := s.db.QueryContext(ctx,
		`SELECT entry_id, page, from_off, excerpt, dims, vec FROM ai_search_embeddings WHERE model_key=?`, model)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	bestByEntry := make(map[string]semanticCandidate)
	for rows.Next() {
		if ctx.Err() != nil {
			return nil, ctx.Err()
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
		return nil, nil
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
	return out, nil
}

func (s *Service) embedQuery(ctx context.Context, modelKey, query string) ([]float32, error) {
	idx := s.indexer
	idx.qMu.Lock()
	for _, entry := range idx.queryCache {
		if entry.model == modelKey && entry.query == query {
			idx.qMu.Unlock()
			return entry.vec, nil
		}
	}
	idx.qMu.Unlock()

	vec, err := s.askForQuery(ctx, modelKey, query)
	if ctx.Err() != nil {
		return nil, ctx.Err() // nobody waits for it any more, which is no fault of the provider
	}
	idx.qMu.Lock()
	defer idx.qMu.Unlock()
	idx.queryError = err
	if err != nil {
		return nil, err
	}
	if len(idx.queryCache) >= queryCacheCap {
		idx.queryCache = idx.queryCache[1:]
	}
	idx.queryCache = append(idx.queryCache, cachedQueryVec{model: modelKey, query: query, vec: vec})
	return vec, nil
}

func (s *Service) askForQuery(ctx context.Context, modelKey, query string) ([]float32, error) {
	prov, rawModel, err := s.providerFor(modelKey)
	if err != nil {
		return nil, errEmbedder
	}
	if isE5Model(rawModel) {
		query = "query: " + query
	}
	ctx, cancel := context.WithTimeout(ctx, queryEmbedTimeout)
	defer cancel()
	vecs, err := prov.embed(ctx, rawModel, []string{query}, embedQuery)
	if ctx.Err() == context.DeadlineExceeded {
		return nil, errors.New("The embedding model did not answer in time.")
	}
	if err != nil {
		return nil, err
	}
	if len(vecs) == 0 {
		return nil, errProvider
	}
	return vecs[0], nil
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
