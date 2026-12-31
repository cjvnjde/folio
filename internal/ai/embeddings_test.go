package ai

import (
	"encoding/json/v2"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"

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
	sequence := noteWrites.Add(1)
	op := vault.Operation{
		Kind: vault.OpKindCreate, OpID: "op-" + strconv.FormatInt(sequence, 10), DeviceID: "test-notes", DeviceSequence: sequence,
		EntityID: id, Path: id + ".md", Text: text,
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

	svc.setDesiredEmbeddingModel(testEmbedder)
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
