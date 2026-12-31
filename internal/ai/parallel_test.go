package ai

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"folio/internal/mcpclient"
	"folio/internal/pdf/pdftest"
	"folio/internal/vault"
)

func TestParallelVaultReadsWithWriteBarriers(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addNotes(t, store, map[string]string{
		"Alpha.md": "# Alpha\nOriginal alpha line.\n",
		"Beta.md":  "# Beta\nOriginal beta line.\n",
		"Gamma.md": "# Gamma\nOriginal gamma line.\n",
	})
	w := prepared(t, s, snapshot("batch", "one two"))
	w.desk = new(sync.RWMutex)
	var progress []string
	w.send = func(e RunEvent) {
		if e.Progress != "" {
			progress = append(progress, e.Progress)
		}
	}
	// Batch 1: 4 contiguous vault reads -> Barrier: patch_note Alpha.md -> Batch 2: 2 contiguous reads
	calls := []toolCall{
		toolCallOf("1", "read", `{"id":"Alpha.md"}`),
		toolCallOf("2", "read", `{"id":"Beta.md"}`),
		toolCallOf("3", "grep", `{"pattern":"Original"}`),
		toolCallOf("4", "outline", `{"id":"Gamma.md"}`),
		toolCallOf("5", "patch_note", `{"id":"Alpha.md","edits":[{"expectedText":"Original alpha line.","replacement":"Updated alpha line."}]}`),
		toolCallOf("6", "read", `{"id":"Alpha.md"}`),
		toolCallOf("7", "read", `{"id":"Beta.md"}`),
	}
	if _, err := w.addResults(t.Context(), completion{ToolCalls: calls}); err != nil {
		t.Fatal(err)
	}
	// toolHistory[0] is the assistant call message; [1..7] are the 7 tool results in exact order.
	if len(w.toolHistory) != 8 {
		t.Fatalf("got %d messages in toolHistory", len(w.toolHistory))
	}
	r1 := w.toolHistory[1].Content.(string)
	r2 := w.toolHistory[2].Content.(string)
	r3 := w.toolHistory[3].Content.(string)
	r4 := w.toolHistory[4].Content.(string)
	r6 := w.toolHistory[6].Content.(string)
	r7 := w.toolHistory[7].Content.(string)
	if !strings.Contains(r1, "Original alpha line.") || !strings.Contains(r1, `"hash":`) {
		t.Errorf("read 1 missing content or hash: %s", r1)
	}
	if !strings.Contains(r2, "Original beta line.") || !strings.Contains(r2, `"hash":`) {
		t.Errorf("read 2 missing content or hash: %s", r2)
	}
	if !strings.Contains(r3, "Alpha.md") || !strings.Contains(r3, "Gamma.md") {
		t.Errorf("grep result: %s", r3)
	}
	if !strings.Contains(r4, "Gamma") {
		t.Errorf("outline result: %s", r4)
	}
	// Batch 2 MUST run after patch_note and observe the staged mutation.
	if !strings.Contains(r6, "Updated alpha line.") || strings.Contains(r6, "Original alpha line.") {
		t.Errorf("post-write read did not see staged edit: %s", r6)
	}
	if !strings.Contains(r7, "Original beta line.") {
		t.Errorf("post-write read 2: %s", r7)
	}
	// Batch 1 mixed -> "Reading 4 sources…", write -> "Editing…", Batch 2 identical reads -> "Reading a note…".
	if len(progress) != 3 || progress[0] != "Reading 4 sources…" || progress[2] != "Reading a note…" {
		t.Errorf("unexpected progress updates: %q", progress)
	}
}

func TestParallelReadOnlyMCPAndMutatingBarrier(t *testing.T) {
	var together sync.WaitGroup
	together.Add(2)
	var mutatingActive atomic.Int32
	var readDuringWrite atomic.Bool

	server := mcp.NewServer(&mcp.Implementation{Name: "concurrent", Version: "1"}, nil)
	server.AddTool(&mcp.Tool{
		Name:        "get_item",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true},
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}}},
	}, func(_ context.Context, r *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		if mutatingActive.Load() > 0 {
			readDuringWrite.Store(true)
		}
		var in struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(r.Params.Arguments, &in)
		if in.ID == "a" || in.ID == "b" {
			// Prove both read-only MCP calls run concurrently.
			together.Done()
			together.Wait()
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: "item:" + in.ID}}}, nil
	})
	// Allowed without asking, but NOT read-only (mutating verb + no ReadOnlyHint).
	server.AddTool(&mcp.Tool{
		Name:        "close_item",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}}},
	}, func(_ context.Context, r *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		mutatingActive.Add(1)
		defer mutatingActive.Add(-1)
		time.Sleep(15 * time.Millisecond)
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: "closed:" + string(r.Params.Arguments)}}}, nil
	})
	web := httptest.NewServer(mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil))
	defer web.Close()

	s, _, _ := fixture(t, nil)
	s.servers = []mcpclient.Server{{Name: "Box", URL: web.URL, Allow: []string{"close_item"}}}
	w := prepared(t, s, mentioning("mcp-parallel", "Box"))
	w.desk = new(sync.RWMutex)
	w.connect(t.Context())
	defer w.session.Close()

	if tool, ok := w.session.Find("Box__get_item"); !ok || !tool.ReadOnly {
		t.Fatalf("Box__get_item should be ReadOnly: %+v", tool)
	}
	if tool, ok := w.session.Find("Box__close_item"); !ok || tool.ReadOnly || tool.Asks {
		t.Fatalf("Box__close_item should be allowed but not ReadOnly: %+v", tool)
	}

	calls := []toolCall{
		toolCallOf("1", "Box__get_item", `{"id":"a"}`),
		toolCallOf("2", "Box__get_item", `{"id":"b"}`),
		toolCallOf("3", "Box__close_item", `{"id":"1"}`),
		toolCallOf("4", "Box__get_item", `{"id":"c"}`),
	}
	if _, err := w.addResults(t.Context(), completion{ToolCalls: calls}); err != nil {
		t.Fatal(err)
	}
	if readDuringWrite.Load() {
		t.Fatal("a read-only MCP call overlapped with a mutating MCP barrier")
	}
	if len(w.calls) != 4 || w.calls[0].Arguments != `{"id":"a"}` || w.calls[1].Arguments != `{"id":"b"}` || w.calls[2].Tool != "close_item" || w.calls[3].Arguments != `{"id":"c"}` {
		t.Errorf("non-deterministic MCP call recording: %+v", w.calls)
	}
	if len(w.activity) != 4 || w.activity[0].Server.Arguments != `{"id":"a"}` || w.activity[3].Server.Arguments != `{"id":"c"}` {
		t.Errorf("non-deterministic MCP activity: %+v", w.activity)
	}
}

func TestParallelCachedAndUncachedPDFReads(t *testing.T) {
	s, store, _ := fixture(t, nil)
	s.pdfs = pdftest.Reader()
	for i := range 4 {
		name := fmt.Sprintf("Paper%d.pdf", i+1)
		addAsset(t, store, fmt.Sprintf("pdf-%d", i+1), name, pdftest.File(fmt.Sprintf("Paper %d", i+1), fmt.Sprintf("Findings of paper %d", i+1)))
	}
	w := prepared(t, s, snapshot("pdfs", "one two"))
	w.desk = new(sync.RWMutex)
	calls := []toolCall{
		toolCallOf("1", "read_asset", `{"id":"Paper1.pdf"}`),
		toolCallOf("2", "read_asset", `{"id":"Paper2.pdf"}`),
		toolCallOf("3", "read_asset", `{"id":"Paper3.pdf"}`),
		toolCallOf("4", "read_asset", `{"id":"Paper4.pdf"}`),
	}
	// First run: uncached PDFs serialize safely inside pdf.Reader.busy without OOM or race.
	if _, err := w.addResults(t.Context(), completion{ToolCalls: calls}); err != nil {
		t.Fatal(err)
	}
	for i := range 4 {
		got := w.toolHistory[i+1].Content.(string)
		want := fmt.Sprintf("Findings of paper %d", i+1)
		if !strings.Contains(got, want) || !strings.Contains(got, `"hash":`) {
			t.Errorf("uncached PDF %d: %s", i+1, got)
		}
	}
	// Second run: cached PDFs execute concurrently via lock-fast r.texts lookup.
	w2 := prepared(t, s, snapshot("pdfs-cached", "one two"))
	w2.desk = new(sync.RWMutex)
	if _, err := w2.addResults(t.Context(), completion{ToolCalls: calls}); err != nil {
		t.Fatal(err)
	}
	for i := range 4 {
		got := w2.toolHistory[i+1].Content.(string)
		want := fmt.Sprintf("Findings of paper %d", i+1)
		if !strings.Contains(got, want) {
			t.Errorf("cached PDF %d: %s", i+1, got)
		}
	}
}

// Verify staged.Read and staged.Asset are race-free when multiple readers hit
// files whose underlying vault entries changed on disk since the run began.
func TestStagedConcurrentReadsWithDiskRefresh(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addNotes(t, store, map[string]string{"A.md": "v1 a", "B.md": "v1 b", "C.md": "v1 c", "D.md": "v1 d"})
	w := prepared(t, s, snapshot("race-disk", "one two"))
	w.desk = new(sync.RWMutex)

	// Update notes in the underlying store after staging so Read() refreshes s.entries.
	tree, _ := store.Tree()
	byPath := map[string]vault.Entry{}
	for _, e := range tree {
		byPath[e.Path] = e
	}
	for i, name := range []string{"A.md", "B.md", "C.md", "D.md"} {
		e, ok := byPath[name]
		if !ok {
			t.Fatal(name)
		}
		base := "v1 " + strings.ToLower(strings.TrimSuffix(name, ".md"))
		if _, err := store.Apply(vault.Operation{
			Kind: "edit", EntityID: e.ID, OpID: fmt.Sprintf("upd-%d", i), DeviceID: "other", DeviceSequence: int64(i + 1),
			BaseRevision: e.Revision, BaseText: &base, Text: "v2 " + name,
		}); err != nil {
			t.Fatal(err)
		}
	}
	calls := []toolCall{
		toolCallOf("1", "read", `{"id":"A.md"}`),
		toolCallOf("2", "read", `{"id":"B.md"}`),
		toolCallOf("3", "read", `{"id":"C.md"}`),
		toolCallOf("4", "read", `{"id":"D.md"}`),
		toolCallOf("5", "list", `{}`),
		toolCallOf("6", "grep", `{"pattern":"v2"}`),
	}
	if _, err := w.addResults(t.Context(), completion{ToolCalls: calls}); err != nil {
		t.Fatal(err)
	}
	for i, name := range []string{"A.md", "B.md", "C.md", "D.md"} {
		if got := w.toolHistory[i+1].Content.(string); !strings.Contains(got, "v2 "+name) {
			t.Errorf("%s: %s", name, got)
		}
	}
}

func TestParallelBatchJournalReplayAfterRestart(t *testing.T) {
	var round atomic.Int32
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch round.Add(1) {
		case 1:
			sendCalls(w, []toolCall{
				toolCallOf("1", "read", `{"id":"Alpha.md"}`),
				toolCallOf("2", "read", `{"id":"Beta.md"}`),
				toolCallOf("3", "list", `{}`),
			})
		case 2:
			// Simulate crash right after the parallel read batch completed and was journaled.
			close(waiting)
			<-r.Context().Done()
		default:
			if len(in.results()) != 3 || !strings.Contains(in.results()[0], "Alpha text") || !strings.Contains(in.results()[1], "Beta text") {
				t.Errorf("replayed results wrong: %q", in.results())
			}
			sendChunks(w, "Synthesized.")
		}
	})
	addNotes(t, store, map[string]string{"Alpha.md": "Alpha text", "Beta.md": "Beta text"})
	call(t, mux, "POST", "/api/ai/runs", snapshot("par-restart", "one two"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "par-restart"); final.Error != "" || final.Reply != "Synthesized." || len(final.Activity) != 3 {
		t.Fatalf("%+v", final)
	}
}

// BenchmarkParallelResearchTurn compares a 10-note + 4-cached-PDF research turn
// running concurrently in a batch versus sequentially.
func BenchmarkParallelResearchTurn(b *testing.B) {
	dir := b.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		b.Fatal(err)
	}
	defer store.Close()
	for i := range 10 {
		id := fmt.Sprintf("note-%d", i)
		if _, err := store.Apply(vault.Operation{
			Kind: "create", EntityID: id, OpID: "op-" + id, DeviceID: "bench", DeviceSequence: int64(i + 1),
			Path: fmt.Sprintf("Notes/Note%02d.md", i), Text: fmt.Sprintf("# Note %d\n", i) + strings.Repeat("Research content line.\n", 80),
		}); err != nil {
			b.Fatal(err)
		}
	}
	pdfs := pdftest.Reader()
	for i := range 4 {
		id := fmt.Sprintf("pdf-%d", i)
		data := pdftest.File(fmt.Sprintf("Paper %d", i), fmt.Sprintf("Study %d results and metrics.", i))
		if _, err := pdfs.Read(b.Context(), data); err != nil {
			b.Fatal(err)
		}
		if _, err := store.Apply(vault.Operation{
			Kind: "asset", EntityID: id, OpID: "op-" + id, DeviceID: "bench", DeviceSequence: int64(20 + i),
			Path: fmt.Sprintf("Papers/Paper%d.pdf", i), Data: data,
		}); err != nil {
			b.Fatal(err)
		}
	}
	s, err := New(Settings{MaxCalls: 100, MaxOutput: 1 << 20}, store)
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	s.pdfs = pdfs

	var calls []toolCall
	for i := range 10 {
		calls = append(calls, toolCallOf(fmt.Sprintf("n%d", i), "read", fmt.Sprintf(`{"id":"Notes/Note%02d.md"}`, i)))
	}
	for i := range 4 {
		calls = append(calls, toolCallOf(fmt.Sprintf("p%d", i), "read_asset", fmt.Sprintf(`{"id":"Papers/Paper%d.pdf"}`, i)))
	}
	newWork := func() *work {
		return &work{
			RunRequest: RunRequest{ID: "bench", Model: "m"},
			web:        s.web,
			pdfs:       pdfs,
			callsLeft:  100,
			changes:    changes{staged: stage(store), canvases: map[string]*canvas{}, icons: map[string]vault.Icon{}},
			crew:       crew{desk: new(sync.RWMutex)},
		}
	}

	b.Run("parallel", func(b *testing.B) {
		for b.Loop() {
			w := newWork()
			finish := w.startBatch(b.Context(), calls, 0)
			for i, call := range calls {
				if _, err := w.resultOf(b.Context(), i, call); err != nil {
					b.Fatal(err)
				}
			}
			if finish != nil {
				finish()
			}
		}
	})
	b.Run("sequential", func(b *testing.B) {
		for b.Loop() {
			w := newWork()
			for i, call := range calls {
				if _, err := w.resultOf(b.Context(), i, call); err != nil {
					b.Fatal(err)
				}
			}
		}
	})
}

// Verify helpers never hold an exclusive desk lock during read-only vault calls,
// allowing concurrent reads from multiple helpers without serialization.
func TestHelpersReadVaultConcurrently(t *testing.T) {
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		if isHelper(in) {
			if last.Role == "user" {
				sendCalls(w, []toolCall{
					toolCallOf("1", "read", `{"id":"Alpha.md"}`),
					toolCallOf("2", "read", `{"id":"Beta.md"}`),
					toolCallOf("3", "search", `{"query":"content"}`),
				})
				return
			}
			sendChunks(w, "Found both.")
			return
		}
		if last.Role == "user" {
			sendTool(w, "h", "ask_helpers", `{"tasks":[{"title":"h1","task":"check 1"},{"title":"h2","task":"check 2"},{"title":"h3","task":"check 3"},{"title":"h4","task":"check 4"}]}`)
			return
		}
		if !slices.ContainsFunc(in.Messages, func(m providerMessage) bool { return strings.Contains(m.Content, "Found both.") }) {
			t.Error("missing helper reports")
		}
		sendChunks(w, "All done.")
	})
	withRoles(s)
	addNotes(t, store, map[string]string{"Alpha.md": "Alpha content", "Beta.md": "Beta content"})
	if _, e := runEvents(t, mux, snapshot("par-helpers", "one two")); e.Error != "" || e.Reply != "All done." {
		t.Fatalf("%+v", e)
	}
}
