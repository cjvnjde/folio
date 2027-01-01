package ai

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"net/http"
	"time"
)

// batchChunkMeta is persisted in ai_search_batch_jobs.manifest so an in-flight async
// batch job can be resumed after a server restart.
type batchChunkMeta struct {
	EntryID     string `json:"e"`
	ContentHash string `json:"h"` // the version of the file, see indexFile
	ChunkHash   []byte `json:"s,omitempty"`
	ChunkIdx    int    `json:"c"`
	Page        int    `json:"p,omitzero"`
	FromOff     int    `json:"f,omitzero"`
	Excerpt     string `json:"x,omitempty"`
}

// batchJob is a job that the provider works on.
type batchJob struct {
	batchEmbedJob
	model     string
	manifest  []batchChunkMeta
	startedAt time.Time
	files     map[string]string // the versions of the files that it embeds
	waiting   map[string]string // and of those that come after it
	done      int               // files that seem ready
	askedAt   time.Time
}

func newBatchJob(model string, job batchEmbedJob, manifest []batchChunkMeta, startedAt time.Time) *batchJob {
	files := make(map[string]string)
	for _, m := range manifest {
		files[m.EntryID] = m.ContentHash
	}
	return &batchJob{batchEmbedJob: job, model: model, manifest: manifest, startedAt: startedAt, files: files, waiting: make(map[string]string)}
}

// askEvery is how long to wait between two questions about the job. A job that takes hours
// is asked about once a minute.
func (j *batchJob) askEvery(least time.Duration) time.Duration {
	return min(max(least, time.Since(j.startedAt)/10), 12*least)
}

// batchesOf is the provider if it has batch jobs, or nil.
func batchesOf(prov provider) batchEmbedder {
	if be, ok := prov.(batchEmbedder); ok && be.supportsBatchEmbed() {
		return be
	}
	return nil
}

func (s *Service) discardBatchJob(modelKey string, cancelRemote bool) {
	s.indexer.mu.Lock()
	if job := s.indexer.job; job != nil && job.model == modelKey {
		s.indexer.job = nil
	}
	s.indexer.mu.Unlock()
	var job batchEmbedJob
	err := s.db.QueryRow(`SELECT job_id, input_file FROM ai_search_batch_jobs WHERE model_key=?`, modelKey).Scan(&job.ID, &job.InputFile)
	_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, modelKey)
	if err == nil && cancelRemote && job.ID != "" {
		if prov, _, pErr := s.providerFor(modelKey); pErr == nil {
			if be := batchesOf(prov); be != nil {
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

// startBatchJob submits as many of these files as fit in one asynchronous 50%-off batch job,
// always whole ones. The others wait for the next job. It is kept in SQLite, so a restart
// of the server goes on with it.
func (s *Service) startBatchJob(ctx context.Context, model, rawModel string, be batchEmbedder, docs []preparedDoc) error {
	maxItems := max(be.maxAsyncBatchItems(), 1)
	useE5 := isE5Model(rawModel)
	var inputs []string
	var manifest []batchChunkMeta
	waiting := make(map[string]string)
	for i, d := range docs {
		if i > 0 && len(inputs)+len(d.chunks) > maxItems {
			for _, later := range docs[i:] {
				waiting[later.id] = later.version
			}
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
				ContentHash: d.version,
				ChunkHash:   ch.sum(),
				ChunkIdx:    ci,
				Page:        ch.page,
				FromOff:     ch.fromOff,
				Excerpt:     ch.excerpt,
			})
		}
	}

	started, err := be.startEmbedBatch(ctx, rawModel, inputs)
	if err != nil {
		return err
	}
	// The job runs and is paid, so it is kept even if the pass was canceled just now.
	if err := s.persistBatchJob(context.WithoutCancel(ctx), model, started, manifest); err != nil {
		return err
	}
	job := newBatchJob(model, started, manifest, time.Now())
	job.waiting = waiting
	s.indexer.report(ctx, func() { s.indexer.job = job })
	return nil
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

// runningJob is the job that was started last, if it isn't over.
func (s *Service) runningJob(ctx context.Context, model string) (*batchJob, error) {
	s.indexer.mu.Lock()
	known := s.indexer.job
	s.indexer.mu.Unlock()
	if known != nil && known.model == model {
		return known, nil
	}
	var id batchEmbedJob
	var raw []byte
	var startedAt int64
	err := s.db.QueryRowContext(ctx, `SELECT job_id, input_file, manifest, created_at FROM ai_search_batch_jobs WHERE model_key=?`, model).Scan(&id.ID, &id.InputFile, &raw, &startedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var manifest []batchChunkMeta
	if json.Unmarshal(raw, &manifest) != nil || len(manifest) == 0 {
		s.forgetBatchJob(model)
		return nil, nil
	}
	job := newBatchJob(model, id, manifest, time.UnixMilli(startedAt))
	s.indexer.report(ctx, func() { s.indexer.job = job })
	return job, ctx.Err()
}

func (s *Service) forgetBatchJob(model string) {
	_, _ = s.db.Exec(`DELETE FROM ai_search_batch_jobs WHERE model_key=?`, model)
	s.indexer.mu.Lock()
	s.indexer.job = nil
	s.indexer.mu.Unlock()
}

// endedBatchError is why a job at the provider brought nothing. Another one would be paid
// again, so that is up to the owner.
type endedBatchError struct{ error }

// checkBatchJob asks the provider how far the running job is, unless it did a moment ago. It
// stores what a finished one brought. It answers nil when no job is running, or not any more.
func (s *Service) checkBatchJob(ctx context.Context, model string, be batchEmbedder) (running *batchJob, err error) {
	idx := s.indexer
	job, err := s.runningJob(ctx, model)
	if job == nil || err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			idx.mu.Lock()
			idx.job = nil // the next try reads it again, if it is still there
			idx.mu.Unlock()
		}
	}()
	idx.mu.Lock()
	least := idx.batchPollInterval
	idx.mu.Unlock()
	if time.Since(job.askedAt) < job.askEvery(least) {
		return job, nil
	}
	job.askedAt = time.Now()

	st, err := be.pollEmbedBatch(ctx, job.batchEmbedJob, len(job.manifest))
	if ctx.Err() != nil {
		// The owner canceled it, or the server stops. Then the job stays in the database, and
		// the server asks about it again after the start.
		return nil, ctx.Err()
	}
	if err != nil {
		// Transient network/5xx/408/429 errors only mean asking again.
		if se, ok := errors.AsType[statusError](err); ok && se.code < 500 && !isTransient(err) {
			if se.code == http.StatusUnauthorized || se.code == http.StatusForbidden {
				return nil, err // the job is still there for a key that works
			}
			s.forgetBatchJob(model)
			return nil, endedBatchError{err}
		}
		return job, nil
	}
	if st.Total > 0 {
		job.done = max(job.done, min(st.Completed, st.Total)*len(job.files)/st.Total)
	}

	switch st.State {
	case "succeeded":
		vecs := st.Vectors
		if len(vecs) == 0 && st.OutputFile == "" {
			vecs = make([][]float32, len(job.manifest)) // every text failed
		}
		for attempt := 1; len(vecs) == 0; attempt++ {
			vecs, err = be.downloadEmbedBatch(ctx, st.OutputFile, len(job.manifest))
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			// The vectors are paid. After an error that can pass, the next pass finds the
			// job again.
			if isTransient(err) {
				if attempt < 3 && sleep(ctx, least) {
					continue
				}
				return nil, err
			}
			if err != nil {
				s.forgetBatchJob(model)
				return nil, endedBatchError{err}
			}
		}
		if err := s.commitBatchVectors(ctx, job, vecs); err != nil {
			return nil, err
		}
		s.forgetBatchJob(model)
		return nil, nil
	case "failed":
		// A job that ran out of time has the vectors that were ready by then.
		if st.OutputFile != "" {
			if vecs, err := be.downloadEmbedBatch(ctx, st.OutputFile, len(job.manifest)); err == nil {
				_ = s.commitBatchVectors(ctx, job, vecs)
			}
		}
		s.forgetBatchJob(model)
		return nil, endedBatchError{errors.New(cmp.Or(st.Error, "batch job failed"))}
	case "cancelled":
		s.forgetBatchJob(model)
		return nil, endedBatchError{errors.New("the provider canceled the batch job")}
	}
	return job, nil
}

// commitBatchVectors stores the files that have a vector for each chunk. The others are sent
// again without a job. A file that changed since the job began can have newer vectors, which
// stay.
func (s *Service) commitBatchVectors(ctx context.Context, job *batchJob, vecs [][]float32) error {
	if len(vecs) != len(job.manifest) {
		return errors.New("batch embedding count mismatch")
	}
	stored, err := s.storedVersions(ctx, job.model)
	if err != nil {
		return err
	}
	skip := make(map[string]bool)
	current := make(map[string]string)
	for _, f := range s.filesToIndex() {
		current[f.id] = f.version
	}
	for id, version := range job.files {
		skip[id] = current[id] == "" || current[id] != version && stored[id] == current[id]
	}
	// The chunks of a file follow each other in a manifest, in their order.
	var docs []preparedDoc
	for i, m := range job.manifest {
		if skip[m.EntryID] {
			continue
		}
		if len(docs) == 0 || m.EntryID != docs[len(docs)-1].id {
			docs = append(docs, preparedDoc{id: m.EntryID, version: m.ContentHash})
		}
		d := &docs[len(docs)-1]
		d.chunks = append(d.chunks, searchChunk{page: m.Page, fromOff: m.FromOff, excerpt: m.Excerpt, hash: m.ChunkHash})
		d.vecs = append(d.vecs, vecs[i])
	}
	whole := docs[:0]
	for _, d := range docs {
		if d.missing() == 0 {
			whole = append(whole, d)
			continue
		}
		// The texts that failed are sent again without a batch, and the others are paid.
		s.indexer.leave(ctx, &s.indexer.alone, d)
		var paid []int
		for i, vec := range d.vecs {
			if vec != nil {
				paid = append(paid, i)
			}
		}
		if err := s.keepParts(ctx, job.model, d, paid); err != nil {
			return err
		}
	}
	return s.saveEmbeddings(ctx, job.model, whole)
}
