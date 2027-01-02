package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
)

type providerInput struct {
	input
	Model           string            `json:"model"`
	ReasoningEffort *string           `json:"reasoning_effort"`
	Messages        []providerMessage `json:"messages"`
	Tools           []offeredTool     `json:"tools"`
	Choice          string            `json:"tool_choice"`
}

type providerMessage struct {
	Role       string     `json:"role"`
	Content    string     `json:"-"`
	ToolCalls  []toolCall `json:"tool_calls"`
	ToolCallID string     `json:"tool_call_id"`
	// Pictures are the data URLs of those that go along.
	Pictures []string `json:"-"`
}

func (m *providerMessage) UnmarshalJSON(data []byte) error {
	type plain providerMessage
	in := struct {
		*plain
		Content jsontext.Value `json:"content"`
	}{plain: (*plain)(m)}
	if err := json.Unmarshal(data, &in); err != nil || len(in.Content) == 0 || in.Content.Kind() == 'n' {
		return err
	}
	if in.Content.Kind() == '"' {
		return json.Unmarshal(in.Content, &m.Content)
	}
	var parts []struct {
		Text  string `json:"text"`
		Image struct {
			URL string `json:"url"`
		} `json:"image_url"`
	}
	if err := json.Unmarshal(in.Content, &parts); err != nil {
		return err
	}
	for _, part := range parts {
		if m.Content += part.Text; part.Image.URL != "" {
			m.Pictures = append(m.Pictures, part.Image.URL)
		}
	}
	return nil
}

// latest reads the message of the owner that waits for an answer.
func (in *providerInput) latest() bool {
	for _, m := range slices.Backward(in.Messages) {
		if m.Role == "user" && json.Unmarshal([]byte(m.Content), &in.input) == nil {
			return true
		}
	}
	return false
}

// said is the chat before that message, one line for each message.
func (in providerInput) said() string {
	var lines []string
	for _, m := range in.Messages[1:] {
		line := m.Role + " " + m.Content
		for _, call := range m.ToolCalls {
			line += " " + call.Function.Name + call.Function.Arguments
		}
		lines = append(lines, line)
	}
	at := len(lines) - 1
	for ; at > 0 && !strings.HasPrefix(lines[at], "user {"); at-- {
	}
	return strings.Join(lines[:at], "\n")
}

// sums tells whether this asks for a summary of the chat.
func (in providerInput) sums() bool {
	return in.Instruction == sumUpPolicy || in.Messages[0].Content == compactPolicy
}

// unknownArguments are those of the latest calls that their tools don't have. The model gets
// an error for them. A test that doesn't look at it would go on without the call, and one
// that expects another error could take this one for it.
func (in providerInput) unknownArguments() (wrong []string) {
	for _, m := range slices.Backward(in.Messages) {
		for _, call := range m.ToolCalls {
			every := slices.Concat(tools.Shared, Own)
			i := slices.IndexFunc(every, func(t tools.Tool) bool { return t.Name == call.Function.Name })
			var args map[string]any
			if i < 0 || json.Unmarshal([]byte(call.Function.Arguments), &args) != nil {
				continue // Neither is a mistake in a name.
			}
			known := every[i].Schema(nil).Properties
			for name := range args {
				if known[name] == nil && (finalReply[name] == nil || !ends(every[i])) {
					wrong = append(wrong, fmt.Sprintf("%s has no argument %q", call.Function.Name, name))
				}
			}
		}
		if len(m.ToolCalls) > 0 {
			break
		}
	}
	return wrong
}

// isProblem tells whether a call was refused.
func isProblem(result string) bool {
	var problem struct{ Code, Message string }
	err := json.Unmarshal([]byte(result), &problem, json.MatchCaseInsensitiveNames(true))
	return err == nil && problem.Code != "" && problem.Message != ""
}

func (in providerInput) offers(name string) bool {
	return slices.ContainsFunc(in.Tools, func(t offeredTool) bool { return t.Function.Name == name })
}

type offeredTool struct {
	Function struct {
		Name string `json:"name"`
	} `json:"function"`
}

func fixture(t *testing.T, upstream func(http.ResponseWriter, *http.Request, providerInput)) (*Service, *vault.Store, http.Handler) {
	t.Helper()
	return providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var in providerInput
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer synthetic" || json.UnmarshalRead(r.Body, &in) != nil || len(in.Messages) < 2 || in.Messages[0].Content != titlePolicy && !in.latest() {
			t.Error("provider received malformed chat request")
			w.WriteHeader(400)
			return
		}
		for _, wrong := range in.unknownArguments() {
			t.Error(wrong)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		// A new chat asks for a name, beside the answer.
		if in.Messages[0].Content == titlePolicy {
			sendChunks(w, "«Name of "+in.Messages[1].Content+".»")
			return
		}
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

// newProvider is the client of a provider that speaks the protocol of OpenAI.
func newProvider(cfg Settings) *bifrostProvider {
	return newOpenAI(cfg.BaseURL, cfg.Key, cfg.KeyFile, cfg.MaxOutput, nil)
}

func newOpenAI(baseURL, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error)) *bifrostProvider {
	prot := ProviderProtocolOpenAI
	if base, err := url.Parse(strings.TrimSpace(baseURL)); err == nil && strings.EqualFold(base.Hostname(), "openrouter.ai") {
		prot = ProviderProtocolOpenRouter
	}
	p, _, _ := newBifrostProvider(nil, prot, baseURL, key, keyFile, maxOutput, dialContext)
	return p
}

func newAnthropic(baseURL, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error)) *bifrostProvider {
	p, _, _ := newBifrostProvider(nil, ProviderProtocolAnthropic, baseURL, key, keyFile, maxOutput, dialContext)
	return p
}

func newGemini(baseURL, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error)) *bifrostProvider {
	p, _, _ := newBifrostProvider(nil, ProviderProtocolGemini, baseURL, key, keyFile, maxOutput, dialContext)
	return p
}

// settingsFor is the configuration of a provider at this address.
func settingsFor(origin string) Settings {
	return Settings{BaseURL: origin + "/v1/", Key: "synthetic", MaxCalls: 32, MaxOutput: 64 << 10}
}

const (
	voiceList = "/v1/audio/transcriptions/models"
	imageList = "/v1/images/models"
)

func modelFixture(t *testing.T, handler http.HandlerFunc) (*Service, *vault.Store, http.Handler) {
	t.Helper()
	// After the service has closed. A panic that Folio survived is a mistake all
	// the same, unless the test made it and counted it.
	t.Cleanup(func() {
		if n := panics.Swap(0); n > 0 {
			t.Errorf("Folio survived %d panics: see the log", n)
		}
	})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Only some providers have lists of what else their models do: voice_test.go
		if r.URL.Path == voiceList || r.URL.Path == imageList {
			http.NotFound(w, r)
			return
		}
		// A service that closes at the end of a test can leave half a request.
		body, err := io.ReadAll(r.Body)
		if err != nil {
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		handler(w, r)
	}))
	t.Cleanup(server.Close)
	store, err := vault.Open(t.TempDir())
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
	s, err := New(settingsFor(server.URL), store)
	if err != nil {
		t.Fatal(err)
	}
	s.pause = time.Millisecond
	s.remark = 0 // Text comes at once, so that tests don't have to wait for it.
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
	return RunRequest{ID: id, DocumentID: "main", BaseRevision: 1, Hash: fmt.Sprintf("%x", sha256.Sum256([]byte(text))), Text: text, Prompt: "Explain"}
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

func addAsset(t *testing.T, store *vault.Store, id, name string, data []byte) {
	t.Helper()
	_, err := store.Apply(vault.Operation{Kind: "asset", OpID: "upload-" + id, EntityID: id, DeviceID: id, DeviceSequence: 1, Path: name, Data: data})
	if err != nil {
		t.Fatal(err)
	}
}

func addNotes(t *testing.T, store *vault.Store, notes map[string]string) {
	t.Helper()
	for path, text := range notes {
		id := strings.NewReplacer("/", "-", " ", "-", ".", "-").Replace(path)
		if _, err := store.Apply(vault.Operation{Kind: "create", EntityID: id, Path: path, Text: text, DeviceID: "test-" + id, DeviceSequence: 1, OpID: "add-" + id}); err != nil {
			t.Fatal(path, err)
		}
	}
}

// use runs one call of the model, and returns what the model gets for it.
func use(t *testing.T, w *work, name, args string) string {
	t.Helper()
	call := toolCall{ID: "call", Type: "function"}
	call.Function.Name, call.Function.Arguments = name, args
	if _, err := w.addResults(t.Context(), completion{ToolCalls: []toolCall{call}}); err != nil {
		t.Fatalf("%s %s: %v", name, args, err)
	}
	for _, m := range slices.Backward(w.toolHistory) {
		if m.Role == "tool" {
			return m.Content.(string)
		}
	}
	return ""
}

func prepared(t *testing.T, s *Service, q RunRequest) *work {
	t.Helper()
	w, err := s.prepare(q)
	if err != nil {
		t.Fatal(err)
	}
	return w
}

type mockTransport func(*http.Request) (*http.Response, error)

func (m mockTransport) RoundTrip(r *http.Request) (*http.Response, error) { return m(r) }

// readCompletion and readStream read an answer through Bifrost using a mock transport.
func (p *bifrostProvider) readCompletion(r io.Reader, contentType string, to listener, _, _ func()) (completion, error) {
	return p.readThroughBifrost(r, contentType, to)
}

func (p *bifrostProvider) readStream(_ any, r io.Reader, contentType string, to listener, _ func()) (completion, error) {
	return p.readThroughBifrost(r, contentType, to)
}

func (p *bifrostProvider) readThroughBifrost(r io.Reader, contentType string, to listener) (completion, error) {
	prev := p.client.Transport
	p.client.Transport = mockTransport(func(req *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {contentType}}, Body: io.NopCloser(r), Request: req}, nil
	})
	defer func() { p.client.Transport = prev }()
	return p.complete(context.Background(), completionRequest{Model: "m", Messages: []message{{Role: "user", Content: "hi"}}, calling: to.calling}, to.text)
}
