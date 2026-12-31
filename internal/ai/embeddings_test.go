package ai

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/vault"
)

const testEmbedder = "p_test::embed"

// embedder is a provider for the semantic index. It keeps every text that it was sent.
type embedder struct {
	*httptest.Server
	mu   sync.Mutex
	sent []string
	// refuse is the status for a request with these texts, or 0 to embed them.
	refuse func(texts []string) int
}

func newEmbedder(t *testing.T) *embedder {
	t.Helper()
	e := &embedder{}
	e.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Input []string `json:"input"`
		}
		if err := json.UnmarshalRead(r.Body, &req); err != nil {
			t.Error(err)
		}
		e.mu.Lock()
		e.sent = append(e.sent, req.Input...)
		refuse := e.refuse
		e.mu.Unlock()
		if refuse != nil {
			if status := refuse(req.Input); status != 0 {
				w.WriteHeader(status)
				return
			}
		}
		data := make([]map[string]any, len(req.Input))
		for i := range req.Input {
			data[i] = map[string]any{"index": i, "embedding": []float32{1, 0}}
		}
		_ = json.MarshalWrite(w, map[string]any{"data": data})
	}))
	t.Cleanup(e.Close)
	return e
}

// take answers which texts were sent since the last call.
func (e *embedder) take() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	sent := e.sent
	e.sent = nil
	return sent
}

func (e *embedder) answer(refuse func(texts []string) int) {
	e.mu.Lock()
	e.refuse = refuse
	e.mu.Unlock()
}

// indexed is a service with this provider, over a vault that the test fills with writeNote.
func (e *embedder) indexed(t *testing.T, store *vault.Store) *Service {
	t.Helper()
	svc, err := New(Settings{MaxCalls: 100, MaxOutput: 1 << 20}, store)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(svc.Close)
	svc.mu.Lock()
	svc.providers["p_test"] = &activeProvider{
		info: ProviderInfo{ID: "p_test", Name: "test", Status: ConnectionStatusActive}, url: e.URL,
		client: newOpenAI(e.URL, "", "", 1<<20, nil),
	}
	svc.mu.Unlock()
	return svc
}

func openVault(t *testing.T) *vault.Store {
	t.Helper()
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	return store
}

// writeNote creates or changes the note with this ID, at the root of the vault.
func writeNote(t *testing.T, store *vault.Store, id, text string) {
	t.Helper()
	writeNoteAt(t, store, id, text, time.Now())
}

func writeNoteAt(t *testing.T, store *vault.Store, id, text string, at time.Time) {
	t.Helper()
	sequence := noteWrites.Add(1)
	op := vault.Operation{
		Kind: vault.OpKindCreate, OpID: "op-" + strconv.FormatInt(sequence, 10), DeviceID: "test-notes", DeviceSequence: sequence,
		EntityID: id, Path: id + ".md", Text: text, EditedAt: at,
	}
	if doc, err := store.Read(id); err == nil {
		op.Kind, op.BaseRevision, op.BaseText = vault.OpKindEdit, doc.Revision, &doc.Text
	}
	if _, err := store.Apply(op); err != nil {
		t.Fatal(err)
	}
}

var noteWrites atomic.Int64

func wantState(t *testing.T, svc *Service, when, want string) {
	t.Helper()
	if got := svc.SearchIndexStatus().State; got != want {
		t.Errorf("%s: state = %q, want %q", when, got, want)
	}
}

func TestIndexStatusTellsOfThePassThatIsDue(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNote(t, store, "first", "Some words")
	svc := provider.indexed(t, store)

	svc.setDesiredEmbeddingModel(testEmbedder, false)
	wantState(t, svc, "after choosing a model", "indexing")
	svc.IndexSearchNow(t.Context())
	wantState(t, svc, "after the pass", "ready")

	svc.ReindexSearch(t.Context(), true)
	wantState(t, svc, "after Re-index", "indexing")
	provider.answer(func([]string) int { return http.StatusUnauthorized })
	svc.IndexSearchNow(t.Context())
	wantState(t, svc, "after a pass that failed", "error")

	svc.ReindexSearch(t.Context(), false)
	wantState(t, svc, "after another try", "indexing")
	if err := svc.ClearSearchIndex(t.Context(), testEmbedder); err != nil {
		t.Fatal(err)
	}
	if got := svc.SearchIndexStatus().State; got == "indexing" {
		t.Error("the index was cleared, and still says that it is indexing")
	}
}

func TestOnlyTheChangedPartOfANoteIsSentAgain(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	var text strings.Builder
	for i := range 20 {
		fmt.Fprintf(&text, "## Part %d\n\nWords of part %d.\n\n", i, i)
	}
	writeNote(t, store, "long", text.String())
	svc := provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	svc.IndexSearchNow(t.Context())
	if got := len(provider.take()); got != 20 {
		t.Fatalf("the first pass sent %d parts, want 20", got)
	}

	longer := strings.Replace(text.String(), "Words of part 7.", "Other words, which are longer.", 1)
	writeNote(t, store, "long", longer)
	svc.IndexSearchNow(t.Context())
	if got := provider.take(); len(got) != 1 || !strings.Contains(got[0], "Other words") {
		t.Errorf("after a change of one part: sent %q", got)
	}
	// Also what was reused counts as part of the new version, at its new place.
	var parts, places int
	doc, err := store.Read("long")
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.db.QueryRow(`SELECT COUNT(*), COUNT(DISTINCT from_off) FROM ai_search_embeddings WHERE content_hash=? AND dims=2`, doc.Hash).Scan(&parts, &places); err != nil || parts != 20 || places != 20 {
		t.Errorf("stored %d parts at %d places: %v", parts, places, err)
	}
	var last int
	if err := svc.db.QueryRow(`SELECT from_off FROM ai_search_embeddings WHERE chunk_idx=19`).Scan(&last); err != nil || last != strings.Index(longer, "## Part 19") {
		t.Errorf("the last part is at %d, want %d: %v", last, strings.Index(longer, "## Part 19"), err)
	}

	// Taking text away sends nothing, and the vectors of another model are no help.
	writeNote(t, store, "long", longer[:strings.Index(longer, "## Part 10")])
	svc.IndexSearchNow(t.Context())
	if got := provider.take(); len(got) != 0 {
		t.Errorf("after deleting parts: sent %q", got)
	}
	svc.setDesiredEmbeddingModel("p_test::other", false)
	svc.IndexSearchNow(t.Context())
	if got := len(provider.take()); got != 10 {
		t.Errorf("the other model got %d parts, want 10", got)
	}
}

func TestANoteRestsBeforeItIsEmbedded(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNote(t, store, "first", "Some words")
	svc := provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)

	// What the owner starts waits for nothing.
	if again := svc.runIndexPass(t.Context(), false, false); again != 0 || len(provider.take()) != 1 {
		t.Errorf("the first pass wants another one after %v", again)
	}
	writeNote(t, store, "first", "Some more words")
	again := svc.runIndexPass(t.Context(), false, true)
	if sent := provider.take(); len(sent) != 0 || again <= noteRest-10*time.Second || again > noteRest {
		t.Errorf("right after a change: sent %q, comes back after %v", sent, again)
	}
	wantState(t, svc, "while a note rests", "ready")

	// A note that somebody keeps changing doesn't wait for ever.
	svc.indexer.mu.Lock()
	svc.indexer.resting["first"] = time.Now().Add(-noteRestMost)
	svc.indexer.mu.Unlock()
	if again := svc.runIndexPass(t.Context(), false, true); again != 0 || len(provider.take()) != 1 {
		t.Errorf("after the longest wait: comes back after %v", again)
	}

	// Nor does one that nobody has changed for a while.
	writeNoteAt(t, store, "second", "Other words", time.Now().Add(-noteRest))
	if again := svc.runIndexPass(t.Context(), false, true); again != 0 || len(provider.take()) != 1 {
		t.Errorf("after a rest: comes back after %v", again)
	}
}

func TestACancelLastsUntilTheOwnerGoesOn(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNote(t, store, "first", "Some words")
	writeNote(t, store, "second", "Other words")
	svc := provider.indexed(t, store)
	model := testEmbedder
	ask := func(svc *Service, method, path string, body any) {
		t.Helper()
		mux := http.NewServeMux()
		svc.Register(mux)
		if rec := callJSON(t, mux, method, path, body); rec.Code != http.StatusOK {
			t.Fatalf("%s %s: %d %s", method, path, rec.Code, rec.Body)
		}
	}
	sends := func(svc *Service, when string, want int) {
		t.Helper()
		svc.IndexSearchNow(t.Context())
		if got := len(provider.take()); got != want {
			t.Errorf("%s: sent %d texts, want %d", when, got, want)
		}
	}
	off := false

	ask(svc, "PUT", "/api/ai/search", SearchSettingsInput{SemanticModel: &model})
	ask(svc, "DELETE", "/api/ai/search/reindex", nil)
	wantState(t, svc, "after a cancel", "paused")
	sends(svc, "after a cancel", 0)
	ask(svc, "PUT", "/api/ai/search", SearchSettingsInput{PapersEnabled: &off})
	sends(svc, "after another setting changed", 0)

	restarted := provider.indexed(t, store)
	wantState(t, restarted, "after a restart", "paused")
	sends(restarted, "after a restart", 0)
	ask(restarted, "POST", "/api/ai/search/reindex", nil)
	wantState(t, restarted, "after going on", "indexing")
	sends(restarted, "after going on", 2)

	// What is stored is kept, unless the owner wants to start over.
	ask(restarted, "DELETE", "/api/ai/search/reindex", nil)
	writeNote(t, store, "third", "More words")
	ask(restarted, "POST", "/api/ai/search/reindex", nil)
	sends(restarted, "after going on with a new note", 1)
	ask(restarted, "POST", "/api/ai/search/reindex?force=1", nil)
	sends(restarted, "after starting over", 3)

	// Clearing the index doesn't pay for it again with the next change.
	ask(restarted, "DELETE", "/api/ai/search/index?model="+model, nil)
	wantState(t, restarted, "after Clear", "paused")
	writeNote(t, store, "third", "Even more words")
	sends(restarted, "after Clear and a change", 0)
	sends(provider.indexed(t, store), "after Clear and a restart", 0)

	other := "p_test::other"
	ask(restarted, "PUT", "/api/ai/search", SearchSettingsInput{SemanticModel: &other})
	sends(restarted, "after picking another model", 3)
	sends(provider.indexed(t, store), "after a restart without a pause", 0)
}

func TestTheIndexTriesAgainWhenAnErrorCanPass(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNoteAt(t, store, "first", "Some words", time.Now().Add(-time.Hour))
	svc := provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)

	provider.answer(func([]string) int { return http.StatusServiceUnavailable })
	for i, want := range []time.Duration{time.Minute, 2 * time.Minute, 4 * time.Minute} {
		if got := svc.runIndexPass(t.Context(), false, true); got != want {
			t.Errorf("error %d: tries again after %v, want %v", i+1, got, want)
		}
	}
	wantState(t, svc, "between two tries", "error")
	for range 20 {
		if got := svc.runIndexPass(t.Context(), false, true); got > indexRetryMost {
			t.Fatalf("tries again only after %v", got)
		}
	}
	provider.answer(func([]string) int { return http.StatusUnauthorized })
	if got := svc.runIndexPass(t.Context(), false, true); got != 0 {
		t.Errorf("a wrong key: tries again after %v", got)
	}

	// A new key wakes the indexer.
	select {
	case <-svc.indexer.wake:
	default:
	}
	if err := svc.reloadConnections(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-svc.indexer.wake:
	default:
		t.Error("the indexer sleeps after the connections changed")
	}
}

// batches is a provider that also has batch jobs, which are over at once.
type batches struct {
	provider
	started  int
	status   batchEmbedStatus
	download func(count int) ([][]float32, error)
	refused  error // for every new job
}

func (b *batches) supportsBatchEmbed() bool { return true }
func (b *batches) maxAsyncBatchItems() int  { return 100 }
func (b *batches) startEmbedBatch(context.Context, string, []string) (batchEmbedJob, error) {
	if b.refused != nil {
		return batchEmbedJob{}, b.refused
	}
	b.started++
	return batchEmbedJob{ID: "job"}, nil
}
func (b *batches) pollEmbedBatch(context.Context, batchEmbedJob, int) (batchEmbedStatus, error) {
	return b.status, nil
}
func (b *batches) downloadEmbedBatch(_ context.Context, _ string, count int) ([][]float32, error) {
	return b.download(count)
}
func (b *batches) cancelEmbedBatch(context.Context, batchEmbedJob) error { return nil }

func (e *embedder) withBatches(t *testing.T, store *vault.Store) (*Service, *batches) {
	t.Helper()
	svc := e.indexed(t, store)
	svc.mu.Lock()
	jobs := &batches{provider: svc.providers["p_test"].client, status: batchEmbedStatus{State: "succeeded", OutputFile: "file"}}
	svc.providers["p_test"].client = jobs
	svc.mu.Unlock()
	svc.indexer.asyncMinChunks = 2
	svc.indexer.batchPollInterval = time.Millisecond
	return svc, jobs
}

func vectors(count int, without ...int) [][]float32 {
	vecs := make([][]float32, count)
	for i := range vecs {
		if !slices.Contains(without, i) {
			vecs[i] = []float32{1, 0}
		}
	}
	return vecs
}

func TestABatchIsNotPaidTwice(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	for _, id := range []string{"first", "second", "third"} {
		writeNote(t, store, id, "Some words")
	}
	svc, jobs := provider.withBatches(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)

	// The connection was lost during the download. The next try gets the same job.
	jobs.download = func(int) ([][]float32, error) { return nil, errProvider }
	if again := svc.runIndexPass(t.Context(), false, false); again != indexRetry {
		t.Errorf("after a lost connection: tries again after %v", again)
	}
	// One text failed, so its file is sent by itself.
	jobs.download = func(count int) ([][]float32, error) { return vectors(count, 1), nil }
	svc.runIndexPass(t.Context(), false, false)
	wantState(t, svc, "after a batch with a text that failed", "ready")
	if sent := provider.take(); jobs.started != 1 || len(sent) != 1 || !strings.Contains(sent[0], "second") {
		t.Errorf("%d jobs were started, and %q was sent without one", jobs.started, sent)
	}
	if n := svc.cachedChunkCount(testEmbedder); n != 3 {
		t.Errorf("%d of 3 notes are indexed", n)
	}

	// What a job had ready when its time was over is kept. Another job is up to the owner.
	svc.ReindexSearch(t.Context(), true)
	jobs.status = batchEmbedStatus{State: "failed", OutputFile: "file", Error: "It took too long."}
	svc.runIndexPass(t.Context(), false, false)
	wantState(t, svc, "after a job that failed", "error")
	writeNote(t, store, "fourth", "More words")
	svc.runIndexPass(t.Context(), false, false)
	if jobs.started != 2 || len(provider.take()) != 0 || svc.cachedChunkCount(testEmbedder) != 2 {
		t.Errorf("%d jobs were started, and %d notes are indexed", jobs.started, svc.cachedChunkCount(testEmbedder))
	}
	jobs.status = batchEmbedStatus{State: "succeeded", OutputFile: "file"}
	jobs.download = func(count int) ([][]float32, error) { return vectors(count), nil }
	svc.ReindexSearch(t.Context(), false)
	svc.runIndexPass(t.Context(), false, false)
	wantState(t, svc, "after the owner tried again", "ready")
}

func TestTheOutputOfTheLargestBatchCanBeRead(t *testing.T) {
	const numbers, digits = 4096, len("-0.000123456789012345678, ")
	for name, p := range map[string]batchEmbedder{"OpenAI": &openAI{}, "Gemini": &geminiProvider{}} {
		items := p.maxAsyncBatchItems()
		if need := int64(items) * int64(numbers*digits); batchOutputLimit(items) < need {
			t.Errorf("%s: %d texts can need %d bytes, and only %d are read", name, items, need, batchOutputLimit(items))
		}
	}
}

func TestAKeyWithoutBatchesStillGetsAnIndex(t *testing.T) {
	for status, sent := range map[int]int{400: 2, 401: 2, 403: 2, 404: 2, 429: 2, 501: 2, 408: 0, 500: 0} {
		store, provider := openVault(t), newEmbedder(t)
		writeNote(t, store, "first", "Some words")
		writeNote(t, store, "second", "Other words")
		svc, jobs := provider.withBatches(t, store)
		jobs.refused = statusError{code: status}
		svc.setDesiredEmbeddingModel(testEmbedder, false)
		svc.IndexSearchNow(t.Context())
		if got := len(provider.take()); got != sent {
			t.Errorf("a new job answers %d: sent %d texts without one, want %d", status, got, sent)
		}
	}
}

func TestATextThatTheModelRefusesKeepsNothingElseOut(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	for i := range 20 {
		writeNote(t, store, fmt.Sprintf("note-%d", i), "Some words")
	}
	writeNote(t, store, "partly", "## Fine\n\nSome words\n\n## Not fine\n\nTOO LONG")
	writeNote(t, store, "refused", "TOO LONG")
	svc := provider.indexed(t, store)
	tooLong := func(texts []string) int {
		if strings.Contains(strings.Join(texts, "\n"), "TOO LONG") {
			return http.StatusBadRequest
		}
		return 0
	}
	provider.answer(tooLong)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	svc.IndexSearchNow(t.Context())
	wantState(t, svc, "with a text that is refused", "ready")
	if st := svc.SearchIndexStatus(); st.Chunks != 21 || st.PartialFiles != 2 {
		t.Errorf("%d parts are indexed, want 21, and %d files have a refused text, want 2", st.Chunks, st.PartialFiles)
	}

	// It is not sent again before it changes.
	provider.take()
	svc.IndexSearchNow(t.Context())
	writeNote(t, store, "partly", "## Fine\n\nOther words\n\n## Not fine\n\nTOO LONG")
	svc.IndexSearchNow(t.Context())
	if sent := provider.take(); len(sent) != 1 || !strings.Contains(sent[0], "Other words") {
		t.Errorf("sent %q again", sent)
	}
	writeNote(t, store, "refused", "Short")
	svc.IndexSearchNow(t.Context())
	if st := svc.SearchIndexStatus(); st.Chunks != 22 || st.PartialFiles != 1 {
		t.Errorf("after it became shorter: %d parts, %d files with a refused text", st.Chunks, st.PartialFiles)
	}

	doc, err := store.Read("partly")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Apply(vault.Operation{Kind: vault.OpKindTrash, OpID: "trash", DeviceID: "test-trash", DeviceSequence: 1, EntityID: "partly", BaseRevision: doc.Revision}); err != nil {
		t.Fatal(err)
	}
	svc.IndexSearchNow(t.Context())
	if st := svc.SearchIndexStatus(); st.PartialFiles != 0 {
		t.Errorf("a file in the trash still counts: %d", st.PartialFiles)
	}

	// A model that refuses everything has an error, after few requests.
	svc.ReindexSearch(t.Context(), true)
	requests := 0
	provider.answer(func([]string) int { requests++; return http.StatusBadRequest })
	svc.IndexSearchNow(t.Context())
	wantState(t, svc, "with a model that refuses everything", "error")
	if requests > 10 {
		t.Errorf("it took %d requests to find out", requests)
	}
}

func TestAFailedSearchForMeaningIsReported(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNote(t, store, "first", "Some words")
	svc := provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	svc.IndexSearchNow(t.Context())

	provider.answer(func([]string) int { return http.StatusPaymentRequired })
	if hits, err := svc.SemanticSearch(t.Context(), "words", ""); err == nil || len(hits) != 0 {
		t.Errorf("without credits: %v, %v", hits, err)
	}
	if got := svc.SearchIndexStatus().QueryError; !strings.Contains(got, "402") {
		t.Errorf("the settings say %q", got)
	}
	// A search that nobody waits for any more says nothing about the provider.
	provider.answer(nil)
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := svc.SemanticSearch(canceled, "other", ""); !errors.Is(err, context.Canceled) {
		t.Errorf("a canceled search: %v", err)
	}
	if got := svc.SearchIndexStatus().QueryError; !strings.Contains(got, "402") {
		t.Errorf("after a canceled search the settings say %q", got)
	}
	if hits, err := svc.SemanticSearch(t.Context(), "words", ""); err != nil || len(hits) != 1 {
		t.Errorf("with credits: %v, %v", hits, err)
	}
	if got := svc.SearchIndexStatus().QueryError; got != "" {
		t.Errorf("after a search that worked, the settings say %q", got)
	}
}
