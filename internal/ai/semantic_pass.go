package ai

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"
	"unicode/utf8"
)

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
		next := s.runIndexPass
		if rest {
			next = s.passWhenDue
		}
		if wait := next(ctx, true, rest); wait > 0 {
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

// passWhenDue is a pass that nobody asked for, such as after a change. It waits until the provider can
// answer again after an error, and says how long that is.
func (s *Service) passWhenDue(ctx context.Context, pace, rest bool) time.Duration {
	s.indexer.mu.Lock()
	wait := time.Until(s.indexer.retryAt)
	s.indexer.mu.Unlock()
	if wait > 0 {
		return wait
	}
	return s.runIndexPass(ctx, pace, rest)
}

// IndexSearchNow runs one synchronous indexing pass for the configured semantic model.
// Intended for tests and deterministic verification.
func (s *Service) IndexSearchNow(ctx context.Context) {
	for {
		wait := s.runIndexPass(ctx, false, false)
		s.indexer.mu.Lock()
		waits := s.indexer.job != nil
		s.indexer.mu.Unlock()
		if !waits || !sleep(ctx, wait) {
			return
		}
	}
}

// sleep answers false when ctx ends before the time is over.
func sleep(ctx context.Context, wait time.Duration) bool {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// sooner is the earlier of two times to come back, where 0 is never.
func sooner(a, b time.Duration) time.Duration {
	if a == 0 || b == 0 {
		return max(a, b)
	}
	return min(a, b)
}

// runIndexPass brings the index up to date, and answers when to come back, or 0. With rest,
// it leaves out the notes that somebody is still writing in. A batch job takes hours, so a
// pass only asks how far it is, and embeds what changed meanwhile without it.
func (s *Service) runIndexPass(parent context.Context, pace, rest bool) (again time.Duration) {
	idx := s.indexer
	idx.mu.Lock()
	model := idx.desiredModel
	if model == "" || idx.paused {
		idx.mu.Unlock()
		return 0
	}
	ctx, cancel := context.WithCancel(parent)
	idx.cancelRun = cancel
	idx.mu.Unlock()

	defer func() {
		cancel()
		idx.mu.Lock()
		idx.cancelRun = nil
		idx.mu.Unlock()
	}()

	failed := func(what string, err error) time.Duration {
		idx.fail(ctx, what+": "+err.Error())
		if _, ended := errors.AsType[endedBatchError](err); ended {
			s.pauseAfterError(ctx)
		}
		return sooner(again, idx.retryIn(err))
	}

	prov, rawModel, err := s.providerFor(model)
	if err != nil {
		idx.fail(ctx, errEmbedder.Error())
		return 0
	}
	batches := batchesOf(prov)

	for {
		// A job that was running before a restart goes on as well.
		var job *batchJob
		if batches != nil {
			if job, err = s.checkBatchJob(ctx, model, batches); err != nil {
				return failed("Batch embedding failed", err)
			}
		}

		files := s.filesToIndex()
		stored, err := s.storedVersions(ctx, model)
		if err != nil {
			idx.fail(ctx, "Could not read the stored embeddings.")
			return again
		}
		s.forgetGone(ctx, model, files, stored)
		plan := idx.plan(files, stored, job, rest)
		again = plan.again

		var docs []preparedDoc
		if len(plan.todo) > 0 {
			idx.report(ctx, func() {
				idx.due()
				idx.batchMode = job != nil
				idx.indexedFiles = plan.done
				idx.totalFiles = len(files)
			})
			// Whole files can go into a batch job. Of the others only some chunks changed.
			whole, chunks := []preparedDoc(nil), 0
			for _, f := range plan.todo {
				if ctx.Err() != nil {
					return again
				}
				d, ok := s.prepareFile(ctx, model, f)
				switch {
				case !ok:
				case len(d.chunks) == 0:
					_, _ = s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=? AND entry_id=?`, model, d.id)
					idx.leave(ctx, &idx.empty, d)
					plan.done++
				case d.missing() == len(d.chunks) && !plan.alone[d.id]:
					whole = append(whole, d)
					chunks += len(d.chunks)
				default:
					docs = append(docs, d)
				}
			}
			switch {
			case batches == nil || !idx.bulk(len(whole), chunks):
				docs = append(whole, docs...)
			case job != nil:
				// So much waits for the next job, which costs half.
				idx.report(ctx, func() {
					for _, d := range whole {
						job.waiting[d.id] = d.version
					}
				})
			default:
				err := s.startBatchJob(ctx, model, rawModel, batches, whole)
				if err == nil {
					continue
				}
				if !refusesBatches(err) {
					return failed("Batch embedding failed", err)
				}
				docs = append(whole, docs...)
			}
		}

		// Fast cross-file synchronous batching for incremental edits, local models,
		// providers without an async Batch API, and for what a batch did not embed.
		if len(docs) > 0 {
			if err := s.runSyncBatchPass(ctx, model, rawModel, prov, docs, plan.done, pace); err != nil {
				return failed("Embedding failed", err)
			}
		}

		idx.report(ctx, func() {
			idx.batchMode = job != nil
			idx.totalFiles = len(files)
			idx.lastError = ""
			idx.failures, idx.retryAt = 0, time.Time{}
			if job != nil {
				idx.state = "indexing"
				idx.indexedFiles = plan.done + len(docs)
				again = sooner(again, job.askEvery(idx.batchPollInterval))
				return
			}
			idx.state = "ready"
			idx.indexedFiles = len(files) - plan.resting
			if idx.activeModel != model {
				_, _ = s.db.Exec(`INSERT OR IGNORE INTO ai_search_models(model_key) VALUES (?)`, model)
				s.activate(model)
			}
		})
		return again
	}
}

// indexPlan says what a pass does.
type indexPlan struct {
	todo    []indexFile
	alone   map[string]bool // of these, the files that don't go into a batch job
	done    int             // files that are up to date, or seem so in the batch job
	resting int             // notes that somebody is still writing in
	again   time.Duration   // when the first of them is due
}

func (idx *searchIndexer) plan(files []indexFile, stored map[string]string, job *batchJob, rest bool) indexPlan {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	plan := indexPlan{alone: make(map[string]bool)}
	since := idx.resting
	idx.resting = make(map[string]time.Time)
	now := time.Now()
	for _, f := range files {
		if stored[f.id] == f.version || idx.empty[f.id] == f.version {
			plan.done++
			continue
		}
		if job != nil && (job.files[f.id] == f.version || job.waiting[f.id] == f.version) {
			continue
		}
		if rest && !f.document {
			first, waits := since[f.id]
			if !waits {
				first = now
			}
			if left := min(noteRest-now.Sub(f.editedAt), noteRestMost-now.Sub(first)); left > 0 {
				idx.resting[f.id] = first
				plan.resting++
				plan.again = sooner(plan.again, left)
				continue
			}
		}
		plan.todo = append(plan.todo, f)
		plan.alone[f.id] = idx.alone[f.id] == f.version
	}
	if job != nil {
		plan.done += job.done
	}
	return plan
}

// bulk tells whether so much goes into a batch job, which costs half and takes longer.
func (idx *searchIndexer) bulk(files, chunks int) bool {
	idx.mu.Lock()
	defer idx.mu.Unlock()
	return files >= idx.asyncMinFiles && chunks >= idx.asyncMinChunks
}

// leave notes the version of a file in one of the maps of the indexer.
func (idx *searchIndexer) leave(ctx context.Context, in *map[string]string, d preparedDoc) {
	idx.report(ctx, func() {
		if *in == nil {
			*in = make(map[string]string)
		}
		(*in)[d.id] = d.version
	})
}

// forgetGone removes the vectors of files that are deleted or have no text any more. A document with
// new content keeps them until that is read, because most of its parts can be the same.
func (s *Service) forgetGone(ctx context.Context, model string, files []indexFile, stored map[string]string) {
	there := make(map[string]bool, len(files))
	for _, f := range files {
		there[f.id] = true
	}
	documents, _ := s.docs.(docTextStore)
	for id := range stored {
		if !there[id] && documents != nil {
			text, _ := documents.DocumentText(id)
			there[id] = text.Waiting
		}
		if !there[id] {
			_, _ = s.db.ExecContext(ctx, `DELETE FROM ai_search_embeddings WHERE model_key=? AND entry_id=?`, model, id)
		}
	}
}

// runSyncBatchPass packs chunks across multiple files into batched POST /embeddings
// (or Gemini :batchEmbedContents) calls and commits completed files per batch.
func (s *Service) runSyncBatchPass(
	ctx context.Context,
	model, rawModel string,
	prov provider,
	docs []preparedDoc,
	done int,
	pace bool,
) error {
	useE5 := isE5Model(rawModel)
	maxChunks := syncBatchMaxChunksRemote
	maxRunes := syncBatchMaxRunesRemote
	batchDelay := 20 * time.Millisecond
	if oa, ok := prov.(*openAI); ok && oa.local {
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
		done += len(completed)
		completed = nil
		s.indexer.report(ctx, func() { s.indexer.indexedFiles = done })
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
		// The last file can go on in the next request.
		if last := all[end-1].docIdx; docRemaining[last] > 0 {
			var paid []int
			for _, item := range all[start:end] {
				if item.docIdx == last {
					paid = append(paid, item.chunkIdx)
				}
			}
			if err := s.keepParts(ctx, model, docs[last], paid); err != nil {
				return err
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

// saveEmbeddings replaces what is stored of these files, all of them or none. A text that the
// provider refused is stored without a vector, so that it is not sent again.
func (s *Service) saveEmbeddings(ctx context.Context, model string, docs []preparedDoc) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	insert, err := tx.PrepareContext(ctx,
		`INSERT INTO ai_search_embeddings(model_key, entry_id, chunk_idx, content_hash, chunk_hash, page, from_off, excerpt, dims, vec) VALUES (?,?,?,?,?,?,?,?,?,?)`)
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
			if _, err := insert.ExecContext(ctx, model, d.id, i, d.version, ch.sum(), ch.page, ch.fromOff, ch.excerpt, len(vec), encodeVec(vec)); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

// unfinished is the version of parts whose file isn't embedded as a whole yet.
const unfinished = "unfinished"

// keepParts stores some chunks of a file that still misses others, so that nobody pays for them
// again after an error or a restart. They stand behind those of the version before, which stay
// until saveEmbeddings replaces them all.
func (s *Service) keepParts(ctx context.Context, model string, d preparedDoc, chunks []int) error {
	const behind = 1 << 30
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, i := range chunks {
		ch, vec := d.chunks[i], d.vecs[i]
		if _, err := tx.ExecContext(ctx,
			`INSERT OR REPLACE INTO ai_search_embeddings(model_key, entry_id, chunk_idx, content_hash, chunk_hash, page, from_off, excerpt, dims, vec) VALUES (?,?,?,?,?,?,?,?,?,?)`,
			model, d.id, behind+i, unfinished, ch.sum(), ch.page, ch.fromOff, ch.excerpt, len(vec), encodeVec(vec)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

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
