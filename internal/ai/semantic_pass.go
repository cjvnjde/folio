package ai

import (
	"context"
	"crypto/sha256"
	"errors"
	"net/http"
	"slices"
	"time"
	"unicode/utf8"

	"folio/internal/vault"
)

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
		case e.Kind == vault.KindAsset && e.Hash != "" && docStore != nil:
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
