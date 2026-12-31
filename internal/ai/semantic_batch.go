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
	ContentHash string `json:"h"`
	ChunkIdx    int    `json:"c"`
	Page        int    `json:"p,omitzero"`
	FromOff     int    `json:"f,omitzero"`
	Excerpt     string `json:"x,omitempty"`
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
