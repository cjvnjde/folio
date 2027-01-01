package ai

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"sync"
	"time"

	"folio/internal/vault"
)

const embeddingsSchema = `
CREATE TABLE IF NOT EXISTS ai_search_embeddings (
 model_key TEXT NOT NULL,
 entry_id TEXT NOT NULL,
 chunk_idx INTEGER NOT NULL,
 content_hash TEXT NOT NULL,
 chunk_hash BLOB,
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
CREATE TABLE IF NOT EXISTS ai_search_models (
 model_key TEXT PRIMARY KEY
);
CREATE TRIGGER IF NOT EXISTS ai_search_embeddings_purged AFTER INSERT ON vault_purged BEGIN
 DELETE FROM ai_search_embeddings WHERE entry_id = NEW.id;
END;
`

// openEmbeddings creates the tables of the index, or brings those of an earlier version up
// to date. content_hash is the version of the file, see indexFile, or that of keepParts. It is
// empty for vectors that the owner wants to replace. chunk_hash is missing in what earlier
// versions stored.
// ai_search_models has the models whose index was complete once.
func openEmbeddings(db *sql.DB) error {
	var known bool
	if err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ai_search_models')`).Scan(&known); err != nil {
		return err
	}
	if _, err := db.Exec(embeddingsSchema); err != nil {
		return err
	}
	if _, err := ensureColumn(db, "ai_search_embeddings", "chunk_hash", "BLOB"); err != nil {
		return err
	}
	if known {
		return nil
	}
	_, err := db.Exec(`INSERT INTO ai_search_models SELECT DISTINCT model_key FROM ai_search_embeddings`)
	return err
}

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
// and rich documents such as Word files, and the counts of the offline lexical index.
type docTextStore interface {
	DocumentText(id string) (text vault.DocumentText, ok bool)
	SearchStats() vault.SearchIndexStats
}

type pdfIndexWatcher interface {
	WatchPDFIndex() (<-chan struct{}, func())
}

var errEmbedder = errors.New("Selected embedding provider is unavailable.")

type searchIndexer struct {
	mu                sync.Mutex
	desiredModel      string
	activeModel       string
	state             string // "idle" | "indexing" | "ready" | "paused" | "error"
	batchMode         bool
	paused            bool      // until the owner goes on or picks a model, also after a restart
	failures          int       // in a row, of those that can pass by themselves
	retryAt           time.Time // when the provider can be asked again after such an error
	indexedFiles      int
	totalFiles        int
	lastError         string
	cancelRun         context.CancelFunc
	wake              chan struct{}
	asyncMinChunks    int
	asyncMinFiles     int
	batchPollInterval time.Duration
	// job is the batch job that the provider works on.
	job *batchJob
	// alone has the versions of the files that a batch job failed with. They are sent
	// without one.
	alone map[string]string
	// empty has the versions of the files without any text, which have no vectors.
	empty map[string]string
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
	idx.mu.Lock()
	defer idx.mu.Unlock()
	if !isTransient(err) {
		idx.retryAt = time.Time{}
		return 0
	}
	wait := min(indexRetry<<min(idx.failures, 10), indexRetryMost)
	idx.failures++
	if se, ok := errors.AsType[statusError](err); ok {
		wait = max(wait, se.wait)
	}
	idx.retryAt = time.Now().Add(wait)
	return wait
}

// setDesiredEmbeddingModel updates the target semantic embedding model without blocking.
// If the index of the new model was complete once, it activates immediately; otherwise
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
		s.activate("")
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
	idx.failures, idx.retryAt = 0, time.Time{}
	idx.alone, idx.empty = nil, nil
	if idx.cancelRun != nil {
		idx.cancelRun()
		idx.cancelRun = nil
	}
	// Going back to a model that was in use before is instant.
	if s.wasComplete(model) {
		s.activate(model)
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

// activate makes a model answer the searches, also after a restart. The caller holds idx.mu.
func (s *Service) activate(model string) {
	if s.indexer.activeModel == model {
		return
	}
	s.indexer.activeModel = model
	_, _ = s.db.Exec(`UPDATE ai_search_settings SET semantic_active=? WHERE singleton=1`, model)
}

func (s *Service) wasComplete(model string) (complete bool) {
	_ = s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM ai_search_models WHERE model_key=?)`, model).Scan(&complete)
	return complete
}

// savePause keeps a pause for the next start. The caller holds s.saving.
func (s *Service) savePause(paused bool) error {
	_, err := s.db.Exec(`UPDATE ai_search_settings SET semantic_paused=? WHERE singleton=1`, paused)
	return err
}

// ReindexSearch triggers a background indexing pass for the configured semantic model,
// which goes on where the last one stopped.
// When force is true, every file is embedded again. Its old vectors stay in use until it has
// the new ones.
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
	idx.failures, idx.retryAt = 0, time.Time{}
	if model == "" {
		idx.mu.Unlock()
		return nil
	}
	idx.alone = nil
	idx.due()
	idx.mu.Unlock()
	defer idx.notify()
	if force {
		s.discardBatchJob(model, true)
		if _, err := s.db.ExecContext(ctx, `UPDATE ai_search_embeddings SET content_hash='' WHERE model_key=?`, model); err != nil {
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
		s.activate("")
	}
	idx.mu.Unlock()
	if paused {
		if err := s.savePause(true); err != nil {
			return err
		}
	}

	if modelKey == "" {
		s.discardAllBatchJobs(true)
		_, err := s.db.ExecContext(ctx, `DELETE FROM ai_search_models; DELETE FROM ai_search_embeddings`)
		return err
	}
	s.discardBatchJob(modelKey, true)
	if _, err := s.db.ExecContext(ctx, `DELETE FROM ai_search_models WHERE model_key=?`, modelKey); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=?`, modelKey)
	return err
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
	idx.mu.Unlock()
	idx.qMu.Lock()
	if idx.queryError != nil && status.ActiveModel != "" {
		status.QueryError = idx.queryError.Error()
	}
	idx.qMu.Unlock()

	// A text that the model refused has a row without a vector.
	rows, err := s.db.Query(`SELECT model_key, COUNT(DISTINCT CASE WHEN dims>0 THEN entry_id END), COUNT(CASE WHEN dims>0 THEN 1 END),
		COALESCE(SUM(LENGTH(vec)), 0), COUNT(DISTINCT CASE WHEN dims=0 THEN entry_id END) FROM ai_search_embeddings GROUP BY model_key ORDER BY model_key`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var cm CachedEmbeddingModel
			var partial int
			if rows.Scan(&cm.Model, &cm.Files, &cm.Chunks, &cm.Bytes, &partial) == nil {
				status.CachedModels = append(status.CachedModels, cm)
				if cm.Model == status.DesiredModel {
					status.PartialFiles = partial
				}
				if cm.Model == status.ActiveModel || (status.ActiveModel == "" && cm.Model == status.DesiredModel) {
					status.Chunks = cm.Chunks
					status.Bytes = cm.Bytes
				}
			}
		}
	}
	return status
}
