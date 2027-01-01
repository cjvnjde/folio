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
	var parts, places, versions int
	if err := svc.db.QueryRow(`SELECT COUNT(*), COUNT(DISTINCT from_off), COUNT(DISTINCT content_hash) FROM ai_search_embeddings WHERE dims=2`).Scan(&parts, &places, &versions); err != nil || parts != 20 || places != 20 || versions != 1 {
		t.Errorf("stored %d parts at %d places of %d versions: %v", parts, places, versions, err)
	}
	var last int
	if err := svc.db.QueryRow(`SELECT from_off FROM ai_search_embeddings WHERE chunk_idx=19`).Scan(&last); err != nil || last != strings.Index(longer, "## Part 19") {
		t.Errorf("the last part is at %d, want %d: %v", last, strings.Index(longer, "## Part 19"), err)
	}

	// A restart forgets nothing of that.
	longer = strings.Replace(longer, "Words of part 3.", "Words that came after a restart.", 1)
	writeNote(t, store, "long", longer)
	svc = provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	svc.IndexSearchNow(t.Context())
	if got := provider.take(); len(got) != 1 || !strings.Contains(got[0], "after a restart") {
		t.Errorf("after a restart and a change of one part: sent %q", got)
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
	// A change is no reason to ask sooner.
	provider.take()
	writeNoteAt(t, store, "second", "More words", time.Now().Add(-time.Hour))
	if got := svc.passWhenDue(t.Context(), false, true); got <= indexRetry || len(provider.take()) != 0 {
		t.Errorf("after a change: tries again after %v", got)
	}
	provider.answer(func([]string) int { return http.StatusUnauthorized })
	if got := svc.runIndexPass(t.Context(), false, true); got != 0 {
		t.Errorf("a wrong key: tries again after %v", got)
	}
	if svc.passWhenDue(t.Context(), false, true); len(provider.take()) == 0 {
		t.Error("a change after another error starts no try")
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
	if n := svc.SearchIndexStatus().Chunks; n != 3 {
		t.Errorf("%d of 3 notes are indexed", n)
	}

	// What a job had ready when its time was over is kept. Another job is up to the owner.
	svc.ReindexSearch(t.Context(), true)
	jobs.status = batchEmbedStatus{State: "failed", OutputFile: "file", Error: "It took too long."}
	svc.runIndexPass(t.Context(), false, false)
	wantState(t, svc, "after a job that failed", "error")
	writeNote(t, store, "fourth", "More words")
	svc.runIndexPass(t.Context(), false, false)
	if n := svc.SearchIndexStatus().Chunks; jobs.started != 2 || len(provider.take()) != 0 || n != 3 {
		t.Errorf("%d jobs were started, and %d notes are indexed", jobs.started, n)
	}
	var old int
	if err := svc.db.QueryRow(`SELECT COUNT(*) FROM ai_search_embeddings WHERE content_hash=''`).Scan(&old); err != nil || old != 1 {
		t.Errorf("%d notes still have their old vectors, want the one that failed: %v", old, err)
	}
	jobs.status = batchEmbedStatus{State: "succeeded", OutputFile: "file"}
	jobs.download = func(count int) ([][]float32, error) { return vectors(count), nil }
	svc.ReindexSearch(t.Context(), false)
	svc.runIndexPass(t.Context(), false, false)
	wantState(t, svc, "after the owner tried again", "ready")
}

func TestABatchKeepsTheOtherPartsOfAFile(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNote(t, store, "first", "Some words")
	writeNote(t, store, "second", "## One\n\n"+strings.Repeat("sun ", 150)+"\n\n## Two\n\n"+strings.Repeat("rain ", 150))
	svc, jobs := provider.withBatches(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	jobs.download = func(count int) ([][]float32, error) { return vectors(count, count-1), nil }
	svc.runIndexPass(t.Context(), false, false)
	wantState(t, svc, "after a batch with a text that failed", "ready")
	if sent := provider.take(); jobs.started != 1 || len(sent) != 1 || !strings.Contains(sent[0], "rain") || svc.SearchIndexStatus().Chunks != 3 {
		t.Errorf("%d jobs, %q was sent without one, and %d of 3 parts are there", jobs.started, sent, svc.SearchIndexStatus().Chunks)
	}
}

// A file can need several requests. What they brought stays when the next one fails.
func TestALongFileIsNotPaidTwice(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	var text strings.Builder
	for i := range 200 {
		fmt.Fprintf(&text, "## Part %d\n\n%s\n\n", i, strings.Repeat(fmt.Sprintf("word%d ", i), 150))
	}
	writeNote(t, store, "long", text.String())
	svc := provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	requests := 0
	refuse := func([]string) int {
		if requests++; requests%3 == 0 {
			return http.StatusTooManyRequests
		}
		return 0
	}
	provider.answer(refuse)
	sent := make(map[string]int)
	for range 5 {
		svc.runIndexPass(t.Context(), false, false)
		for _, part := range provider.take() {
			sent[part]++
		}
	}
	wantState(t, svc, "after five tries", "ready")
	for part, times := range sent {
		if times > 2 {
			t.Errorf("sent %d times: %.20q", times, part)
		}
	}
	var left int
	if err := svc.db.QueryRow(`SELECT COUNT(*) FROM ai_search_embeddings WHERE content_hash=?`, unfinished).Scan(&left); err != nil || left != 0 || svc.SearchIndexStatus().Chunks != len(sent) {
		t.Errorf("%d parts are left over, and %d of %d are there: %v", left, svc.SearchIndexStatus().Chunks, len(sent), err)
	}

	// The next version stops halfway, and then the note has its old text again. Nothing is missing,
	// and the parts of the version in between don't stay.
	requests = 1
	writeNote(t, store, "long", strings.ReplaceAll(text.String(), "word", "other"))
	svc.runIndexPass(t.Context(), false, false)
	provider.take()
	writeNote(t, store, "long", text.String())
	svc.runIndexPass(t.Context(), false, false)
	wantState(t, svc, "with the old text again", "ready")
	if again := provider.take(); len(again) != 0 || svc.SearchIndexStatus().Chunks != len(sent) {
		t.Errorf("sent %d parts again, and %d of %d are there", len(again), svc.SearchIndexStatus().Chunks, len(sent))
	}
}

// The index can be faster than who reads the text of a new version.
func TestAReplacedDocumentKeepsWhatIsPaid(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	store.SetDocumentExtractor(func(p string) bool { return strings.HasSuffix(p, ".docx") }, func(_ context.Context, _ string, data []byte) (string, []string, error) {
		if len(data) < 10 {
			return "", nil, errors.New("broken")
		}
		return "Book", strings.Split(string(data), "|"), nil
	})
	revision := int64(0)
	put := func(data string) {
		t.Helper()
		op := vault.Operation{Kind: vault.OpKindAsset, OpID: fmt.Sprint("book-", revision), DeviceID: "books", DeviceSequence: revision + 1, EntityID: "book", Path: "Book.docx", Data: []byte(data), BaseRevision: revision}
		if _, err := store.Apply(op); err != nil {
			t.Fatal(err)
		}
		revision++
	}
	svc := provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	put("page one|page two|page three")
	store.IndexPDFsNow(t.Context())
	svc.runIndexPass(t.Context(), false, false)
	if sent := provider.take(); len(sent) != 3 {
		t.Fatalf("sent %q", sent)
	}

	put("page one|page two|page three, changed")
	svc.runIndexPass(t.Context(), false, false)
	store.IndexPDFsNow(t.Context())
	svc.runIndexPass(t.Context(), false, false)
	if sent := provider.take(); len(sent) != 1 || !strings.Contains(sent[0], "changed") {
		t.Errorf("sent %q, want only the page that changed", sent)
	}

	// A file that nobody can read has nothing to find.
	put("broken")
	store.IndexPDFsNow(t.Context())
	svc.runIndexPass(t.Context(), false, false)
	if n := svc.SearchIndexStatus().Chunks; n != 0 {
		t.Errorf("%d parts of a broken file are left", n)
	}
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

	// It is not sent again before it changes, also after a restart.
	provider.take()
	svc.IndexSearchNow(t.Context())
	svc = provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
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

// apply does something with a file that is not a change of its text.
func apply(t *testing.T, store *vault.Store, kind vault.OpKind, id, path string) {
	t.Helper()
	doc, err := store.Read(id)
	if err != nil {
		t.Fatal(err)
	}
	sequence := noteWrites.Add(1)
	if _, err := store.Apply(vault.Operation{
		Kind: kind, OpID: "op-" + strconv.FormatInt(sequence, 10), DeviceID: "test-notes", DeviceSequence: sequence,
		EntityID: id, Path: path, BaseRevision: doc.Revision,
	}); err != nil {
		t.Fatal(err)
	}
}

func TestANoteIsFoundByItsNewTitle(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNote(t, store, "Untitled", "Some words")
	svc := provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	svc.IndexSearchNow(t.Context())
	provider.take()

	apply(t, store, vault.OpKindMove, "Untitled", "Photosynthesis.md")
	svc.IndexSearchNow(t.Context())
	if got := provider.take(); len(got) != 1 || !strings.HasPrefix(got[0], "Photosynthesis") {
		t.Errorf("after a new title: sent %q", got)
	}
	apply(t, store, vault.OpKindMove, "Untitled", "Biology/Photosynthesis.md")
	svc.IndexSearchNow(t.Context())
	if got := provider.take(); len(got) != 0 {
		t.Errorf("after a move to another folder: sent %q", got)
	}
}

func TestTheIndexOfAnEarlierVersionIsNotPaidAgain(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNote(t, store, "first", "## One\n\nSome words\n\n## Two\n\nOther words")
	svc := provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	svc.IndexSearchNow(t.Context())
	provider.take()

	// It stored the hash of the file and none of the chunks, and didn't know which models
	// were complete.
	doc, err := store.Read("first")
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range []string{
		`UPDATE ai_search_embeddings SET content_hash='` + doc.Hash + `'`,
		`ALTER TABLE ai_search_embeddings DROP COLUMN chunk_hash`,
		`DROP TABLE ai_search_models`,
	} {
		if _, err := svc.db.Exec(change); err != nil {
			t.Fatal(err)
		}
	}
	svc = provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	if got := svc.SearchIndexStatus().ActiveModel; got != testEmbedder {
		t.Errorf("right after the update, %q answers the searches", got)
	}
	svc.IndexSearchNow(t.Context())
	writeNote(t, store, "first", "## One\n\nSome words\n\n## Two\n\nNew words")
	svc.IndexSearchNow(t.Context())
	if got := provider.take(); len(got) != 1 || !strings.Contains(got[0], "New words") {
		t.Errorf("after the update and a change: sent %q", got)
	}
}

func TestAModelAnswersOnceItsIndexIsComplete(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	for i := range syncBatchMaxChunksRemote + 1 { // more than one request
		writeNote(t, store, fmt.Sprintf("note-%d", i), "Some words")
	}
	svc := provider.indexed(t, store)
	ask := func(svc *Service, model string) {
		t.Helper()
		mux := http.NewServeMux()
		svc.Register(mux)
		if rec := callJSON(t, mux, "PUT", "/api/ai/search", map[string]string{"semanticModel": model}); rec.Code != http.StatusOK {
			t.Fatalf("PUT: %d %s", rec.Code, rec.Body)
		}
	}
	wantActive := func(svc *Service, when, want string) {
		t.Helper()
		if got := svc.SearchIndexStatus().ActiveModel; got != want {
			t.Errorf("%s: %q answers, want %q", when, got, want)
		}
	}
	ask(svc, testEmbedder)
	wantActive(svc, "before the first index", "")
	svc.IndexSearchNow(t.Context())
	wantActive(svc, "after the first index", testEmbedder)

	// The other model gets only a part of the notes.
	other := "p_test::other"
	requests := 0
	provider.answer(func([]string) int {
		if requests++; requests > 1 {
			return http.StatusServiceUnavailable
		}
		return 0
	})
	ask(svc, other)
	svc.IndexSearchNow(t.Context())
	wantState(t, svc, "after a part", "error")
	wantActive(svc, "after a part", testEmbedder)
	ask(svc, testEmbedder)
	ask(svc, other)
	wantActive(svc, "after going back and forth", testEmbedder)
	restarted := provider.indexed(t, store)
	wantActive(restarted, "after a restart", testEmbedder)

	provider.answer(nil)
	restarted.IndexSearchNow(t.Context())
	wantActive(restarted, "after the rest", other)
	ask(restarted, testEmbedder)
	wantActive(restarted, "going back", testEmbedder)
	ask(restarted, "")
	wantActive(restarted, "turned off", "")
	wantActive(provider.indexed(t, store), "turned off and restarted", "")
}

func TestTheOldIndexIsUsedUntilTheNewOneIsThere(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNote(t, store, "first", "Some words")
	writeNote(t, store, "second", "Other words")
	svc := provider.indexed(t, store)
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	svc.IndexSearchNow(t.Context())
	provider.take()
	finds := func(when string) {
		t.Helper()
		if hits, err := svc.SemanticSearch(t.Context(), "words", ""); err != nil || len(hits) != 2 {
			t.Errorf("%s: finds %v, %v", when, hits, err)
		}
	}
	finds("before") // The question stays in memory, so it needs no provider.

	provider.answer(func([]string) int { return http.StatusServiceUnavailable })
	if err := svc.ReindexSearch(t.Context(), true); err != nil {
		t.Fatal(err)
	}
	finds("after Re-index")
	svc.IndexSearchNow(t.Context())
	finds("after it failed")
	provider.answer(nil)
	provider.take()
	svc.IndexSearchNow(t.Context())
	if sent := provider.take(); len(sent) != 2 {
		t.Errorf("Re-index sent %q", sent)
	}
	finds("after it is done")
}

func TestChangesDuringABatchJobDontWaitForIt(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	for _, id := range []string{"first", "second", "third"} {
		writeNote(t, store, id, "Some words of "+id)
	}
	svc, jobs := provider.withBatches(t, store)
	jobs.download = func(count int) ([][]float32, error) { return vectors(count), nil }
	jobs.status = batchEmbedStatus{State: "running", Total: 3, Completed: 1}
	svc.setDesiredEmbeddingModel(testEmbedder, false)
	pass := func() { svc.runIndexPass(t.Context(), false, false) }
	want := func(when, state string, started, indexed int, sent ...string) {
		t.Helper()
		got := provider.take()
		st := svc.SearchIndexStatus()
		if st.State != state || st.BatchMode != (state == "indexing") || st.IndexedFiles != indexed || jobs.started != started || !slices.EqualFunc(got, sent, strings.Contains) {
			t.Errorf("%s: %s with %d files, %d jobs, sent %q", when, st.State, st.IndexedFiles, jobs.started, got)
		}
	}
	pass()
	want("while the job runs", "indexing", 1, 1)

	writeNote(t, store, "first", "Newer words of first")
	writeNote(t, store, "fourth", "Words of fourth")
	svc.indexer.asyncMinChunks = 3
	pass()
	want("after two changes", "indexing", 1, 3, "Newer words", "of fourth")
	// So much at once waits for the next job.
	for _, id := range []string{"a", "b", "c"} {
		writeNote(t, store, id, "Many words")
	}
	pass()
	want("after many new notes", "indexing", 1, 3)
	writeNote(t, store, "a", "Changed words")
	pass()
	want("after a change of one that waits", "indexing", 1, 4, "Changed words")

	jobs.status = batchEmbedStatus{State: "succeeded", OutputFile: "file"}
	svc.indexer.job.askedAt = time.Time{}
	svc.indexer.asyncMinChunks = 2
	pass()
	want("after the job", "ready", 2, 7)
	pass()
	want("with nothing left", "ready", 2, 7)
	doc, err := store.Read("first")
	if err != nil {
		t.Fatal(err)
	}
	var excerpt string
	if err := svc.db.QueryRow(`SELECT excerpt FROM ai_search_embeddings WHERE entry_id='first'`).Scan(&excerpt); err != nil || excerpt != doc.Text {
		t.Errorf("the old job left %q of the newer note: %v", excerpt, err)
	}
}

func TestAJobThatRunsLongIsAskedAboutLessOften(t *testing.T) {
	for age, want := range map[time.Duration]time.Duration{0: 5 * time.Second, 5 * time.Minute: 30 * time.Second, 10 * time.Hour: time.Minute} {
		job := &batchJob{startedAt: time.Now().Add(-age)}
		if got := job.askEvery(5 * time.Second).Round(time.Second); got != want {
			t.Errorf("after %v: every %v, want %v", age, got, want)
		}
	}
}

func TestTheSizeOfAnIndexIsKnownBeforeItIsPaid(t *testing.T) {
	store, provider := openVault(t), newEmbedder(t)
	writeNote(t, store, "first", strings.Repeat("word ", 200))
	writeNote(t, store, "second", strings.Repeat("слово ", 200))
	svc, _ := provider.withBatches(t, store)
	mux := http.NewServeMux()
	svc.Register(mux)
	estimate := func(query string) (out SearchIndexEstimate) {
		t.Helper()
		rec := callJSON(t, mux, "GET", "/api/ai/search/estimate?"+query, nil)
		if err := json.Unmarshal(rec.Body.Bytes(), &out); rec.Code != http.StatusOK || err != nil {
			t.Fatalf("%s: %d %s", query, rec.Code, rec.Body)
		}
		return out
	}
	model := "model=" + testEmbedder
	first := estimate(model)
	if first.Files != 2 || first.Tokens < 700 || first.Tokens > 900 || first.Cost != nil || first.Local {
		t.Errorf("without a price: %+v", first)
	}
	if len(provider.take()) != 0 {
		t.Error("the provider was asked")
	}
	cost := func(query string) float64 {
		t.Helper()
		out := estimate(query)
		if out.Cost == nil {
			t.Fatalf("%s: no cost", query)
		}
		return *out.Cost
	}
	svc.mu.Lock()
	svc.config.Prices = map[string]ModelPrice{testEmbedder: {Read: 2}}
	svc.mu.Unlock()
	full := float64(first.Tokens) * 2 / million
	if got := cost(model); got != full/2 {
		t.Errorf("a batch job costs %v, want half of %v", got, full)
	}
	svc.indexer.asyncMinFiles = 5
	if got := cost(model); got != full {
		t.Errorf("without a job it costs %v, want %v", got, full)
	}

	svc.setDesiredEmbeddingModel(testEmbedder, false)
	svc.IndexSearchNow(t.Context())
	if got := estimate(model); got.Files != 0 || got.Tokens != 0 {
		t.Errorf("with a complete index: %+v", got)
	}
	if got := estimate(model + "&force=1"); got.Files != 2 || got.Tokens != first.Tokens {
		t.Errorf("for a new index: %+v", got)
	}
	if rec := callJSON(t, mux, "GET", "/api/ai/search/estimate?model=p_gone::x", nil); rec.Code != http.StatusBadRequest {
		t.Errorf("a provider that is gone: %d", rec.Code)
	}
}
