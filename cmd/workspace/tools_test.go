package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"fmt"
	"image"
	"image/png"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"folio/internal/ai"
	"folio/internal/backup"
	"folio/internal/bridge"
	"folio/internal/mcpclient"
	"folio/internal/sandbox"
	"folio/internal/tools"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// The tools and arguments that only one side has. contributing/tools.md says why, and
// how to add a tool. Don't make this list longer to get a test to pass: what
// one AI can do, the other one should be able to do too.
var (
	onlyAssistant = []string{"control_app", "remember", "read_memory", "open_server", "save_file", "run_python", "make_picture", "edit_image", "draw_on_image", "search_chats", "ask_helpers", "ask_advanced", "screen_items", "update_plan", "ask_owner", "pin_finding"}
	onlyMCP       = []string{"upload_asset", "clear_trash", "git_status", "git_sync", "list_ai_logs", "read_ai_log", "list_ai_chats", "read_ai_chat"}
	extra         = []string{"finalReply", "expectedRevision", "idempotencyKey"}
)

// offered is a tool as a model sees it.
type offered struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

func TestTheAssistantAndAgentsHaveTheSameTools(t *testing.T) {
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	note := vault.Operation{Kind: "create", OpID: "create", EntityID: "main", Path: "Main.md", DeviceID: "test", DeviceSequence: 1}
	if _, err := store.Apply(note); err != nil {
		t.Fatal(err)
	}
	assistant, agents := ofAssistant(t, store), ofAgents(t, dir, store)

	doc, err := os.ReadFile("../../contributing/tools.md")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range append(append(append([]string{"import_asset"}, onlyAssistant...), onlyMCP...), extra...) {
		if !bytes.Contains(doc, []byte("`"+name+"`")) {
			t.Errorf("contributing/tools.md doesn't explain the exception %s", name)
		}
	}
	for _, name := range onlyAssistant {
		if _, ok := assistant[name]; !ok || agents[name].Name != "" {
			t.Errorf("%s is not a tool of the assistant alone", name)
		}
		delete(assistant, name)
	}
	for _, name := range onlyMCP {
		if _, ok := agents[name]; !ok || assistant[name].Name != "" {
			t.Errorf("%s is not a tool of agents alone", name)
		}
		delete(agents, name)
	}
	for _, shared := range tools.Shared {
		a, b := assistant[shared.Name], agents[shared.Name]
		if a.Name == "" || !reflect.DeepEqual(a, b) {
			t.Errorf("%s differs\nassistant %+v\nagents    %+v", shared.Name, a, b)
		}
		delete(assistant, shared.Name)
		delete(agents, shared.Name)
	}
	if len(assistant)+len(agents) > 0 {
		t.Errorf("these tools are not in internal/tools: %v %v", assistant, agents)
	}
}

// The page for people who write instructions or a client lists the tools by hand.
func TestTheReferenceHasTheToolsOfAgents(t *testing.T) {
	dir := t.TempDir()
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	page, err := os.ReadFile("../../docs/agents/tools.md")
	if err != nil {
		t.Fatal(err)
	}
	for name, tool := range ofAgents(t, dir, store) {
		row := regexp.MustCompile("(?m)^\\|[^|]*`" + name + "`.*$").Find(page)
		if row == nil {
			t.Errorf("docs/agents/tools.md doesn't have %s", name)
		}
		words := slices.Collect(maps.Keys(tool.Parameters["properties"].(map[string]any)))
		if name == "guide" {
			for _, topic := range tools.Topics {
				words = append(words, topic.Name)
			}
		}
		for _, word := range words {
			if !regexp.MustCompile(`\b` + word + `\b`).Match(row) {
				t.Errorf("%s: docs/agents/tools.md doesn't have %s", name, word)
			}
		}
	}
}

// common leaves out the arguments that belong to one side.
func common(t *testing.T, tool offered) offered {
	t.Helper()
	properties, _ := tool.Parameters["properties"].(map[string]any)
	required, _ := tool.Parameters["required"].([]any)
	var rest []any
	for _, name := range extra {
		delete(properties, name)
	}
	for _, name := range required {
		if _, ok := properties[name.(string)]; ok {
			rest = append(rest, name)
		}
	}
	tool.Parameters["properties"], tool.Parameters["required"] = properties, rest
	return tool
}

// ofAssistant are the tools that a provider gets with a message in the chat, or with a
// comment on a picture.
func ofAssistant(t *testing.T, store *vault.Store) map[string]offered {
	t.Helper()
	found := map[string]offered{}
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/models") {
			io.WriteString(w, `{"data":[{"id":"model"},{"id":"expert"}]}`)
			return
		}
		var in struct {
			Tools []struct {
				Function offered `json:"function"`
			} `json:"tools"`
		}
		if err := json.UnmarshalRead(r.Body, &in); err != nil {
			t.Error(err)
		}
		for _, tool := range in.Tools {
			found[tool.Function.Name] = common(t, tool.Function)
		}
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer provider.Close()
	s, err := ai.New(ai.Settings{BaseURL: provider.URL, Key: "key", MaxCalls: 1, MaxOutput: 1 << 10, Web: tools.WebConfig{SearchKey: "key"}, Servers: []mcpclient.Server{{Name: "Tracker", URL: "http://127.0.0.1:1/mcp"}}, Sandbox: sandbox.Config{URL: "http://127.0.0.1:1"}}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)
	hash := func(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewGray(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	const link = "![Cat](cat.png)"
	about := vault.Thread{ID: "about", DocumentID: "note", To: len(link), Quote: link, Status: vault.ThreadStatusOpen, Messages: []vault.Message{{ID: "1", Author: "user", Text: "A hat"}}}
	for i, op := range []vault.Operation{
		{Kind: "asset", EntityID: "cat", Path: "cat.png", Data: picture.Bytes()},
		{Kind: "create", EntityID: "note", Path: "Cat.md", Text: link},
		{Kind: "thread", EntityID: "note", BaseRevision: 1, Thread: &about},
	} {
		op.OpID, op.DeviceID, op.DeviceSequence = fmt.Sprintf("op-%d", i), "pictures", int64(i+1)
		if _, err := store.Apply(op); err != nil {
			t.Fatal(err)
		}
	}
	details := "More than a line"
	// It gets the tools of a topic together with the topic, and one for the details in its memory.
	var topics strings.Builder
	for _, topic := range tools.Topics {
		topics.WriteString(topic.Words[0] + " ")
	}
	for _, request := range []struct {
		method, path string
		body         any
	}{
		{"PUT", "/api/ai/models", ai.ModelSettings{Model: "model", Models: map[string][]string{"model": {}, "expert": {}}, Advanced: ai.ModelChoice{Model: "expert"}, ImageModel: "model", ImageModels: []string{"model"}, DecisionModel: "model"}},
		{"PUT", "/api/ai/memories/line", ai.MemoryText{Text: "A line", Details: &details}},
		{"POST", "/api/ai/runs", ai.RunRequest{ID: "run", DocumentID: "main", BaseRevision: 1, Hash: hash(nil), Prompt: topics.String()}},
		{"GET", "/api/ai/runs/run/events", nil}, // until the run is over
		{"POST", "/api/ai/runs", ai.RunRequest{ID: "hat", DocumentID: "note", BaseRevision: 1, Text: link, Hash: hash([]byte(link)), Prompt: "A hat", ThreadID: "about", Selection: &ai.Selection{To: len(link), Quote: link}, Picture: &ai.CommentPicture{ID: "cat", Hash: hash(picture.Bytes())}}},
		{"GET", "/api/ai/runs/hat/events", nil},
	} {
		body, err := json.Marshal(request.body)
		if err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(request.method, request.path, bytes.NewReader(body)))
		if w.Code != 200 {
			t.Fatalf("%s: %s", request.path, w.Body)
		}
	}
	return found
}

type bearer struct{ http.RoundTripper }

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer token")
	return b.RoundTripper.RoundTrip(r)
}

// ofAgents are the tools that an agent finds over MCP.
func ofAgents(t *testing.T, dir string, store *vault.Store) map[string]offered {
	t.Helper()
	git, err := backup.New(dir, store, backup.Config{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { git.Close() })
	// The kernel takes only short paths for a socket.
	short, err := os.MkdirTemp("", "mcp")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(short) })
	socket := filepath.Join(short, "s")
	grant := fmt.Sprintf(`[{"tokenSHA256":"%x","scopes":["read"]}]`, sha256.Sum256([]byte("token")))
	if _, err := bridge.New(t.Context(), bridge.Config{Grants: grant, Socket: socket, Origin: "https://notes.example", Web: tools.WebConfig{SearchKey: "key"}, Screens: tools.NewScreens()}, store, git); err != nil {
		t.Fatal(err)
	}
	client, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint: "http://localhost/mcp", DisableStandaloneSSE: true,
		HTTPClient: &http.Client{Transport: bearer{&http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		}}}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	found := map[string]offered{}
	for tool, err := range client.Tools(t.Context(), nil) {
		if err != nil {
			t.Fatal(err)
		}
		parameters, _ := tool.InputSchema.(map[string]any)
		found[tool.Name] = common(t, offered{tool.Name, tool.Description, parameters})
	}
	return found
}
