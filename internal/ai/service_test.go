package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"folio/internal/vault"
)

type providerInput struct {
	input
	Model           string  `json:"model"`
	ReasoningEffort *string `json:"reasoning_effort"`
	Messages        []struct {
		Role       string     `json:"role"`
		Content    string     `json:"content"`
		ToolCalls  []toolCall `json:"tool_calls"`
		ToolCallID string     `json:"tool_call_id"`
	} `json:"messages"`
	Tools []struct {
		Function struct {
			Name string `json:"name"`
		} `json:"function"`
	} `json:"tools"`
}

func fixture(t *testing.T, upstream func(http.ResponseWriter, *http.Request, providerInput)) (*Service, *vault.Store, http.Handler) {
	t.Helper()
	return providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var in providerInput
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer synthetic" || json.UnmarshalRead(r.Body, &in) != nil || len(in.Messages) < 2 || json.Unmarshal([]byte(in.Messages[1].Content), &in.input) != nil {
			t.Error("provider received malformed chat request")
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		upstream(w, r, in)
	})
}

func providerFixture(t *testing.T, handler http.HandlerFunc) (*Service, *vault.Store, http.Handler) {
	t.Helper()
	s, store, mux := modelFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"synthetic-model"},{"id":"other-model"},{"id":"fast"},{"id":"camera"},{"id":"illustrator"}]}`)
			return
		}
		handler(w, r)
	})
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model:      "synthetic-model",
		Models:     map[string][]string{"synthetic-model": {"low", "medium"}, "other-model": {"high"}, "fast": {}},
		ImageModel: "illustrator", ImageModels: []string{"camera", "illustrator"},
	}, 200)
	return s, store, mux
}

func modelFixture(t *testing.T, handler http.HandlerFunc) (*Service, *vault.Store, http.Handler) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	t.Setenv("AI_API_KEY_FILE", "")
	t.Setenv("AI_API_KEY", "synthetic")
	t.Setenv("AI_BASE_URL", server.URL+"/v1/")
	t.Setenv("AI_MAX_CALLS", "")
	t.Setenv("AI_MAX_OUTPUT_BYTES", "")
	root := t.TempDir()
	store, err := vault.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	for i, op := range []vault.Operation{
		{Kind: "create", EntityID: "main", Path: "Main.md", Text: "one two"},
		{Kind: "create", EntityID: "extra", Path: "Extra.md", Text: "explicit reference"},
		{Kind: "create", EntityID: "other", Path: "Other.md", Text: "not attached"},
	} {
		op.DeviceID = "test"
		op.DeviceSequence = int64(i + 1)
		op.OpID = "create-" + op.EntityID
		if _, err := store.Apply(op); err != nil {
			t.Fatal(err)
		}
	}
	s, err := New(root, store)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	mux := http.NewServeMux()
	s.Register(mux)
	return s, store, mux
}

func sendChunks(w http.ResponseWriter, chunks ...string) {
	for _, chunk := range chunks {
		body, _ := json.Marshal(chunk)
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s}}]}\n\n", body)
		w.(http.Flusher).Flush()
	}
	io.WriteString(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
}

func sendTool(w http.ResponseWriter, id, name string, args ...string) {
	fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":%q,\"type\":\"function\",\"function\":{\"name\":%q,\"arguments\":\"\"}}]}}]}\n\n", id, name)
	for _, chunk := range args {
		body, _ := json.Marshal(chunk)
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":%s}}]}}]}\n\n", body)
	}
	io.WriteString(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\ndata: [DONE]\n\n")
}

func sendCalls(w http.ResponseWriter, calls []toolCall) {
	body, _ := json.Marshal(calls)
	fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":%s},\"finish_reason\":\"tool_calls\"}]}\n\n", body)
}

func snapshot(id, text string) RunRequest {
	return RunRequest{ID: id, DocumentID: "main", BaseRevision: 1, Hash: fmt.Sprintf("%x", sha256.Sum256([]byte(text))), Text: &text, Prompt: "Explain"}
}

func call(t *testing.T, mux http.Handler, method, path string, q any, status int) []byte {
	t.Helper()
	body, err := json.Marshal(q)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(body))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("%s %s: wanted %d, got %d: %s", method, path, status, w.Code, w.Body.String())
	}
	return w.Body.Bytes()
}

func runEvents(t *testing.T, mux http.Handler, q RunRequest) (string, RunEvent) {
	t.Helper()
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	raw := call(t, mux, "GET", "/api/ai/runs/"+q.ID+"/events", nil, 200)
	var answer string
	for line := range bytes.SplitSeq(raw, []byte("\n")) {
		if data, ok := bytes.CutPrefix(line, []byte("data: ")); ok {
			var e RunEvent
			if err := json.Unmarshal(data, &e); err != nil {
				t.Fatal(err)
			}
			if e.Done {
				return answer, e
			}
			if len(e.Edits) != 0 {
				t.Fatal("published unvalidated edits")
			}
			answer += e.Delta
		}
	}
	t.Fatal("missing terminal event")
	return "", RunEvent{}
}

func TestScopedChatReplay(t *testing.T) {
	var calls atomic.Int32
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls.Add(1)
		if in.Model != "synthetic-model" || in.ReasoningEffort != nil {
			t.Error("missing model or overridden provider thinking default")
		}
		switch in.Instruction {
		case "Explain":
			if in.Editable == nil || in.Editable.Text != "latest unsynced" || len(in.ReadOnly) != 1 || in.ReadOnly[0].Text != "explicit reference" || len(in.History) != 0 {
				t.Errorf("wrong context: %+v", in)
			}
		case "Continue":
			if len(in.History) != 2 || in.History[1].Text != "two chunks" {
				t.Errorf("lost conversation: %+v", in.History)
			}
		case "New":
			if len(in.History) != 0 {
				t.Error("new conversation received other history")
			}
		}
		sendChunks(w, "two ", "chunks")
	})
	q := snapshot("first", "latest unsynced")
	q.ContextIDs = []string{"extra"}
	for range 2 {
		stream, e := runEvents(t, mux, q)
		if stream != "two chunks" || e.Reply != stream || e.Error != "" || len(e.Edits) > 0 {
			t.Fatalf("bad answer: %s %+v", stream, e)
		}
	}
	if calls.Load() != 1 {
		t.Fatal("retry contacted provider twice")
	}
	q.Prompt = "Different"
	call(t, mux, "POST", "/api/ai/runs", q, 409)
	q.ID, q.Prompt, q.ConversationID = "second", "Continue", "first"
	runEvents(t, mux, q)
	q.ID, q.Prompt, q.ConversationID = "third", "New", "third"
	runEvents(t, mux, q)
	var chats []Conversation
	data := call(t, mux, "GET", "/api/files/main/chat", nil, 200)
	if json.Unmarshal(data, &chats) != nil || len(chats) != 2 || chats[0].ID != "third" || len(chats[1].Messages) != 4 || chats[1].Messages[1].Text != "two chunks" {
		t.Fatalf("invalid history: %s", data)
	}
	// A fresh service has no cached runs, but still rejects completed IDs.
	restarted, err := New("", store)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	fresh := http.NewServeMux()
	restarted.Register(fresh)
	call(t, fresh, "POST", "/api/ai/runs", q, 409)
}

func addAsset(t *testing.T, store *vault.Store, id, name string, data []byte) {
	t.Helper()
	_, err := store.Apply(vault.Operation{Kind: "asset", OpID: "upload-" + id, EntityID: id, DeviceID: id, DeviceSequence: 1, Path: name, Data: data})
	if err != nil {
		t.Fatal(err)
	}
}

func TestMixedChatAttachments(t *testing.T) {
	const source = `export const label = <span>café</span>`
	const pdf = "%PDF-1.7\n%\xff\x00\n%%EOF\n"
	const gif = "GIF89a\x01\x00\x01\x00"
	_, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct {
				Content jsontext.Value `json:"content"`
			} `json:"messages"`
		}
		var parts []struct {
			Type string `json:"type"`
			Text string `json:"text"`
			File struct {
				Name string `json:"filename"`
				Data string `json:"file_data"`
			} `json:"file"`
			Image struct {
				URL string `json:"url"`
			} `json:"image_url"`
		}
		var in input
		if json.UnmarshalRead(r.Body, &req) != nil || len(req.Messages) != 2 || json.Unmarshal(req.Messages[1].Content, &parts) != nil || len(parts) != 3 || parts[0].Type != "text" || json.Unmarshal([]byte(parts[0].Text), &in) != nil {
			t.Error("expected scoped text and two media parts")
			w.WriteHeader(400)
			return
		}
		if in.Editable == nil || in.Editable.Text != "one" || len(in.ReadOnly) != 1 || in.ReadOnly[0].File != "label.TSX" || in.ReadOnly[0].Text != source {
			t.Errorf("source attachment escaped read-only scope: %+v", in)
		}
		if parts[1].Type != "file" || parts[1].File.Name != "Brief.PDF" || parts[1].File.Data != "data:application/pdf;base64,"+base64.StdEncoding.EncodeToString([]byte(pdf)) {
			t.Error("PDF not sent as a named, intact file part")
		}
		if parts[2].Type != "image_url" || parts[2].Image.URL != "data:image/gif;base64,"+base64.StdEncoding.EncodeToString([]byte(gif)) {
			t.Error("lost image alongside PDF")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		sendChunks(w, "Summary")
	})
	addAsset(t, store, "source", "label.TSX", []byte(source))
	addAsset(t, store, "pdf", "files/Brief.PDF", []byte(pdf))
	addAsset(t, store, "gif", "figure.gif", []byte(gif))
	q := snapshot("mixed", "one two")
	from := 0
	q.Selection = &Selection{From: &from, To: 3, Quote: "one"}
	q.ContextIDs = []string{"source", "pdf", "gif"}
	if _, e := runEvents(t, mux, q); e.Reply != "Summary" || e.Error != "" {
		t.Fatalf("mixed attachments failed: %+v", e)
	}
}

func TestAttachmentTypesAndBudget(t *testing.T) {
	s, store, _ := fixture(t, func(http.ResponseWriter, *http.Request, providerInput) {
		t.Error("unexpected provider request")
	})
	q := snapshot("bounded", "one two")
	for i, invalid := range []struct {
		name string
		data string
	}{
		{"fake.pdf", "ordinary text"},
		{"renamed.pdf", "GIF89a"},
		{"renamed.go", "%PDF-1.7\n%%EOF"},
		{"binary.py", "a\x00b"},
		{"invalid.rs", "\xff"},
		{"unknown.bin", "not source code"},
		{"large.pdf", "%PDF-1.7\n" + strings.Repeat(" ", 2<<20)},
	} {
		id := fmt.Sprintf("asset-%d", i)
		addAsset(t, store, id, invalid.name, []byte(invalid.data))
		q.ContextIDs = []string{id}
		if _, err := s.prepare(q); err != errContext {
			t.Errorf("expected refusal for %s, got %v", invalid.name, err)
		}
	}

	// Eight calls fit with just the 2 MiB PDF, but not with the image as well.
	pdf := make([]byte, 2<<20)
	copy(pdf, "%PDF-1.7\n")
	addAsset(t, store, "pdf", "manual.pdf", pdf)
	addAsset(t, store, "gif", "chart.gif", []byte("GIF89a"))
	q = snapshot("long", strings.Repeat("a", 48<<10))
	q.ContextIDs = []string{"pdf"}
	if w, err := s.prepare(q); err != nil || w.callsLeft != 8 {
		t.Fatalf("expected eight calls with a 2 MiB PDF: %v", err)
	}
	q.ContextIDs = append(q.ContextIDs, "gif")
	if w, err := s.prepare(q); err != nil || w.callsLeft != 7 {
		t.Fatalf("combined media did not reduce the tool round budget: %v", err)
	}
}

func TestInlineProposalAndInvalidScope(t *testing.T) {
	var count atomic.Int32
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		count.Add(1)
		if in.Editable == nil || in.Editable.Text != "two" || len(in.History) == 0 || in.History[0].Text != "earlier comment" || in.Instruction == "Explain" && len(in.History) != 1 {
			t.Errorf("wrong inline scope: %+v", in)
		}
		for _, tool := range in.Tools {
			if tool.Function.Name == "list_comments" || tool.Function.Name == "read_comment" || tool.Function.Name == "update_vault" {
				t.Error("inline thread was offered page-only tools")
			}
		}
		if in.Instruction == "List comments" {
			sendTool(w, "list", "list_comments", `{}`)
			return
		}
		sendTool(w, "edit", "apply_edits", `{"reply":"Reworded","edits":[`, `{"regionId":"part-1","expected":"two","replacement":"three"}]}`)
	})
	thread := vault.Thread{ID: "passage", DocumentID: "main", From: 4, To: 7, Quote: "two", Status: "open", Messages: []vault.Message{{ID: "1", Author: "user", Text: "earlier comment"}, {ID: "2", Author: "user", Text: "Explain"}}}
	if _, err := store.Apply(vault.Operation{OpID: "comment", DeviceID: "test", DeviceSequence: 4, EntityID: "main", Kind: "thread", BaseRevision: 1, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
	q := snapshot("inline", "one two")
	q.ThreadID = "passage"
	call(t, mux, "POST", "/api/ai/runs", q, 400)
	from := 0
	q.Selection = &Selection{From: &from, To: 3, Quote: "one"}
	call(t, mux, "POST", "/api/ai/runs", q, 409)
	from = 4
	q.Selection.To, q.Selection.Quote = 7, "two"
	hash := q.Hash
	q.Hash = "forged"
	call(t, mux, "POST", "/api/ai/runs", q, 409)
	q.Hash = hash
	deltas, e := runEvents(t, mux, q)
	if count.Load() != 1 || deltas != "" || e.Error != "" || len(e.Edits) != 1 || e.Edits[0] != (ProposedEdit{From: 4, To: 7, Expected: "two", Replacement: "three"}) {
		t.Fatalf("wrong proposal: %s %+v", deltas, e)
	}
	if doc, err := store.Read("main"); err != nil || doc.Text != "one two" {
		t.Fatal("proposal modified note")
	}
	q.ID, q.Prompt = "escape", "List comments"
	if _, e := runEvents(t, mux, q); e.Error != errTool.Error() || count.Load() != 2 {
		t.Fatalf("allowed a comment lookup from an inline thread: %+v", e)
	}
	if string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)) != "[]" {
		t.Fatal("inline conversation leaked into page chat")
	}
}

func TestWholePageAtomicFailure(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		// A valid edit must not escape alongside an edit to an unissued region.
		sendTool(w, "edit", "apply_edits", `{"reply":"Updated","edits":[
			{"regionId":"part-1","expected":"First","replacement":"Intro"},
			{"regionId":"part-2","expected":"Last","replacement":"End"}]}`)
	})
	q := snapshot("all", "# First\n"+strings.Repeat("a", 6100)+"\n# Last\n"+strings.Repeat("b", 100))
	q.Prompt = "Change both headings"
	delta, e := runEvents(t, mux, q)
	if e.Error != errPatch.Error() || delta != "" || len(e.Edits) != 0 || e.Reply != "" {
		t.Fatalf("partial results escaped: %+v", e)
	}
}

func TestNothingToChangeIsAReply(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		tool, args, _ := strings.Cut(in.Instruction, " ")
		sendTool(w, "call", tool, args)
	})
	for i, prompt := range []string{
		`apply_edits {"reply":"All good.","edits":[]}`,
		`apply_edits {"reply":"All good.","edits":[{"regionId":"part-1","expected":"one","replacement":"one"}]}`,
		`update_vault {"reply":"All good."}`,
	} {
		q := snapshot(fmt.Sprintf("same-%d", i), "one two")
		q.Prompt = prompt
		if _, e := runEvents(t, mux, q); e.Error != "" || e.Reply != "All good." || len(e.Edits)+len(e.Actions) != 0 {
			t.Errorf("%s: %+v", prompt, e)
		}
	}
	// Without changes there is no outcome to wait for.
	if chats := string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)); strings.Count(chats, "All good.") != 3+3 || strings.Contains(chats, "unconfirmed") {
		t.Error(chats)
	}
}

func TestSavingAnAnswerBlocksNothingElse(t *testing.T) {
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		sendChunks(w, "answer")
	})
	writer, err := store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Rollback()
	if _, err := writer.Exec(`INSERT INTO ai_completed(request_id) VALUES ('other')`); err != nil {
		t.Fatal(err)
	}
	call(t, mux, "POST", "/api/ai/runs", snapshot("waiting", "one two"), 200)
	for range 20 {
		read := make(chan struct{})
		go func() {
			s.Config()
			close(read)
		}()
		select {
		case <-read:
		case <-time.After(2 * time.Second):
			t.Fatal("the session waits for the database")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := writer.Rollback(); err != nil {
		t.Fatal(err)
	}
	if _, e := runEvents(t, mux, snapshot("waiting", "one two")); e.Reply != "answer" || e.Error != "" {
		t.Fatal(e)
	}
}

func TestAbsentValuesAreLeftOut(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		for _, name := range []string{`"lines"`, `"bytes"`, `"selection"`} {
			if strings.Contains(in.Messages[1].Content, name) {
				t.Errorf("sent %s for a short page", name)
			}
		}
		sendChunks(w, "Hello")
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("short", "one two"), 200)
	const want = "id: 1\ndata: {\"delta\":\"Hello\"}\n\nid: 2\ndata: {\"done\":true,\"reply\":\"Hello\"}\n\n"
	if got := string(call(t, mux, "GET", "/api/ai/runs/short/events", nil, 200)); got != want {
		t.Error(got)
	}
}

func TestLongAnswerIsNotCutOff(t *testing.T) {
	t.Setenv("AI_BASE_URL", "https://provider.example/v1")
	p, _ := configuredProvider()
	synctest.Test(t, func(t *testing.T) {
		body, answer := io.Pipe()
		p.client.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			context.AfterFunc(r.Context(), func() { body.CloseWithError(r.Context().Err()) })
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: body, Request: r}, nil
		})
		go func() {
			for range 4 {
				time.Sleep(2 * time.Minute)
				io.WriteString(answer, `data: {"choices":[{"delta":{"content":"a"}}]}`+"\n\n")
			}
			io.WriteString(answer, "data: [DONE]\n\n")
		}()
		if out, err := p.complete(t.Context(), completionRequest{}, nil); err != nil || out.Content != "aaaa" {
			t.Errorf("%q, %v", out.Content, err)
		}
	})
}

func TestSlowRequestTimesOut(t *testing.T) {
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		<-r.Context().Done()
	})
	s.requestTimeout = 50 * time.Millisecond
	for path, body := range map[string]any{
		"/api/ai/images": ImageRequest{Prompt: "paint"},
		"/api/ai/emoji":  EmojiRequest{Query: "garden"},
	} {
		if got := string(call(t, mux, "POST", path, body, 502)); !strings.Contains(got, errTimeout.Error()) {
			t.Errorf("%s: %s", path, got)
		}
	}
}

func TestCancelDisconnectsProvider(t *testing.T) {
	entered, aborted := make(chan struct{}), make(chan struct{})
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		close(entered)
		select {
		case <-r.Context().Done():
			close(aborted)
		case <-time.After(3 * time.Second):
			t.Error("provider not canceled")
		}
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("stop", "one two"), 200)
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("provider not contacted")
	}
	call(t, mux, "DELETE", "/api/ai/runs/stop", nil, 204)
	select {
	case <-aborted:
	case <-time.After(2 * time.Second):
		t.Fatal("DELETE did not cancel upstream request")
	}
	if !bytes.Contains(call(t, mux, "GET", "/api/ai/runs/stop/events", nil, 200), []byte("canceled")) {
		t.Error("missing cancellation event")
	}
	if string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)) != "[]" {
		t.Fatal("canceled request stored")
	}
}

type linkOnlyStore struct {
	*vault.Store
	t *testing.T
}

func (s linkOnlyStore) Read(id string) (vault.Document, error) {
	if id != "main" {
		s.t.Errorf("opened link-only document %s", id)
	}
	return s.Store.Read(id)
}
func (s linkOnlyStore) Asset(id string) (*os.File, vault.Entry, error) {
	s.t.Errorf("opened link-only asset %s", id)
	return s.Store.Asset(id)
}

func TestReadAttachmentOnDemand(t *testing.T) {
	var calls atomic.Int32
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Files) != 2 || !in.Files[0].LinkOnly || !in.Files[1].OnDemand || strings.Contains(in.Messages[1].Content, "not attached") {
			t.Errorf("unexpected file scope: %+v", in.Files)
		}
		if calls.Add(1) == 1 {
			if len(in.ReadOnly) > 0 || strings.Contains(in.Messages[1].Content, "explicit reference") {
				t.Error("file content sent before a read")
			}
			sendTool(w, "read", "read_attachment", `{"path":"Extra.md"}`)
			return
		}
		if len(in.ReadOnly) != 1 || in.ReadOnly[0].Text != "explicit reference" {
			t.Errorf("wrong context: %+v", in.ReadOnly)
		}
		sendChunks(w, "done")
	})
	q := snapshot("on-demand", "one two")
	q.AutoIDs = []string{"extra"}
	q.LinkIDs = []string{"other"}
	if _, done := runEvents(t, mux, q); done.Error != "" || done.Reply != "done" || calls.Load() != 2 {
		t.Fatal(done)
	}
	work, err := s.prepare(q)
	if err != nil {
		t.Fatal(err)
	}
	var call toolCall
	call.Function.Name = "read_attachment"
	for _, args := range []string{`{"path":"Other.md"}`, `{"path":"../Extra.md"}`, `{"path":"Main.md"}`} {
		call.Function.Arguments = args
		if _, err := work.lookup(call); !correctable(err) {
			t.Fatalf("read outside scope: %s, %v", args, err)
		}
	}
	if _, err := store.Apply(vault.Operation{DeviceID: "test", DeviceSequence: 4, OpID: "changed", EntityID: "extra", Kind: "edit", BaseRevision: 1, Text: "new contents"}); err != nil {
		t.Fatal(err)
	}
	call.Function.Arguments = `{"path":"Extra.md"}`
	if _, err := work.lookup(call); err != errSnapshot {
		t.Fatalf("read a changed file: %v", err)
	}
	image := describeFile("Main.md", vault.Entry{Path: "assets/Test image.PNG"})
	if image.Image != "![Test image.PNG](assets/Test%20image.PNG)" {
		t.Fatal(image)
	}
}

func TestLinkOnlyChat(t *testing.T) {
	const link = "[Guide (1).zip](assets/Guide%20%281%29.zip)"
	service, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Files) != 2 || !in.Files[0].LinkOnly || in.Files[0].Markdown != link || in.Files[0].Bytes <= 2<<20 || !in.Files[1].LinkOnly || in.Files[1].Markdown != "[Extra](Extra.md)" || len(in.ReadOnly) != 0 || strings.Contains(in.Messages[1].Content, "explicit reference") {
			t.Errorf("wrong link metadata: %+v", in.Files)
		}
		sendTool(w, "add", "apply_edits", `{"reply":"Linked","edits":[{"regionId":"part-1","expected":"two","replacement":"two `+link+`"}]}`)
	})
	addAsset(t, store, "zip", "assets/Guide (1).zip", bytes.Repeat([]byte("hidden"), 512<<10))
	service.docs = linkOnlyStore{store, t}
	q := snapshot("linkonly", "one two")
	q.LinkIDs = []string{"zip", "extra"}
	_, done := runEvents(t, mux, q)
	if done.Error != "" || len(done.Edits) != 1 || done.Edits[0].Replacement != "two "+link {
		t.Fatal(done)
	}
	if doc, err := store.Read("main"); err != nil || doc.Text != "one two" {
		t.Fatal("AI wrote directly to the note")
	}
	q.ID = "duplicate"
	q.ContextIDs = []string{"extra"}
	call(t, mux, "POST", "/api/ai/runs", q, 400)
}
