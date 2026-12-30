package mcpclient

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// A panic that Folio survived is a mistake all the same, unless a test made it
// and counted it. It must not pass for a server that is down.
func TestMain(m *testing.M) {
	code := m.Run()
	if n := panics.Load(); n > 0 && code == 0 {
		fmt.Fprintf(os.Stderr, "Folio survived %d panics: see the log\n", n)
		code = 1
	}
	os.Exit(code)
}

func TestParse(t *testing.T) {
	good := `[{"name":"linear","url":"https://mcp.linear.app/mcp","token":"t","allow":["create_issue"]},{"name":"Home-2","url":"http://127.0.0.1:9000/mcp"}]`
	list, err := Parse(good)
	if err != nil || len(list) != 2 || list[0].Allow[0] != "create_issue" || list[0].Host() != "mcp.linear.app" {
		t.Fatal(list, err)
	}
	if list, err := Parse("  "); err != nil || list != nil {
		t.Fatal("no setting is no server", list, err)
	}
	for name, raw := range map[string]string{
		"not JSON":        `name=secret-value`,
		"unknown field":   `[{"name":"a","url":"https://a.example","command":"secret-value"}]`,
		"no name":         `[{"url":"https://a.example","token":"secret-value"}]`,
		"with a space":    `[{"name":"a b","url":"https://a.example","token":"secret-value"}]`,
		"like a passage":  `[{"name":"Selection","url":"https://a.example","token":"secret-value"}]`,
		"twice":           `[{"name":"a","url":"https://a.example"},{"name":"A","url":"https://b.example","token":"secret-value"}]`,
		"plain HTTP":      `[{"name":"a","url":"http://a.example","token":"secret-value"}]`,
		"in the address":  `[{"name":"a","url":"https://me:secret-value@a.example"}]`,
		"no address":      `[{"name":"a","token":"secret-value"}]`,
		"no header at al": `[{"name":"a","url":"https://a.example","header":"X: y","token":"secret-value"}]`,
	} {
		if _, err := Parse(raw); err == nil || strings.Contains(err.Error(), "secret-value") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func tool(name string, annotations *mcp.ToolAnnotations) *mcp.Tool {
	return &mcp.Tool{Name: name, Description: "About " + name, Annotations: annotations, InputSchema: map[string]any{"type": "object"}}
}

func TestWhatAsks(t *testing.T) {
	yes, no := true, false
	reads := &mcp.ToolAnnotations{ReadOnlyHint: true}
	server := Server{Name: "s", Allow: []string{"create_issue"}}
	for _, c := range []struct {
		tool *mcp.Tool
		asks bool
	}{
		{tool("list_issues", reads), false},
		{tool("getIssue", &mcp.ToolAnnotations{ReadOnlyHint: true, DestructiveHint: &no}), false},
		{tool("list_updates", reads), false},
		// Without a hint, or with one that something else speaks against.
		{tool("list_issues", nil), true},
		{tool("list_issues", &mcp.ToolAnnotations{}), true},
		{tool("list_issues", &mcp.ToolAnnotations{ReadOnlyHint: true, DestructiveHint: &yes}), true},
		{tool("delete_issue", reads), true},
		{tool("deleteIssue", reads), true},
		{tool("issue.SEND", reads), true},
		{tool("run-query", reads), true},
		// The owner allowed this one, and no other.
		{tool("create_issue", nil), false},
		{tool("create_issues", nil), true},
	} {
		got, ok := server.tool(c.tool)
		if !ok || got.Asks != c.asks {
			t.Errorf("%s %+v: asks %v", c.tool.Name, c.tool.Annotations, got.Asks)
		}
	}
}

func TestToolsForTheModel(t *testing.T) {
	server := Server{Name: "files"}
	got, ok := server.tool(tool("read.file/now", nil))
	if !ok || got.Name != "files__read_file_now" || got.Own != "read.file/now" || !strings.Contains(string(got.Schema), `"properties":{}`) {
		t.Fatalf("%+v", got)
	}
	long, _ := server.tool(tool(strings.Repeat("x", 100), nil))
	other, _ := server.tool(tool(strings.Repeat("x", 101), nil))
	if len(long.Name) != longestName || long.Name == other.Name {
		t.Fatal("long names have to stay apart:", long.Name, other.Name)
	}
	if _, ok := server.tool(&mcp.Tool{Name: "odd", InputSchema: map[string]any{"type": "string"}}); ok {
		t.Fatal("a model can only call with an object")
	}
	wordy := tool("wordy", nil)
	wordy.Description = strings.Repeat("ä", noteBytes)
	if got, _ := server.tool(wordy); len(got.Description) > noteBytes+100 {
		t.Fatal("description is", len(got.Description))
	}
}

// serve runs an MCP server that wants a token, and counts requests without it.
func serve(t *testing.T, add func(*mcp.Server), options ...*mcp.ServerOptions) Server {
	t.Helper()
	server := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "1"}, append(options, nil)[0])
	add(server)
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil)
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer synthetic" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	t.Cleanup(web.Close)
	return Server{Name: "test", URL: web.URL, Token: "synthetic"}
}

func answering(text string) mcp.ToolHandler {
	return func(_ context.Context, r *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: text + string(r.Params.Arguments)}}}, nil
	}
}

func TestSession(t *testing.T) {
	server := serve(t, func(s *mcp.Server) {
		s.AddTool(tool("echo", &mcp.ToolAnnotations{ReadOnlyHint: true}), answering("heard "))
		s.AddTool(tool("long", nil), answering(strings.Repeat("é", resultBytes)))
		s.AddTool(tool("fail", nil), func(context.Context, *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return &mcp.CallToolResult{IsError: true, Content: []mcp.Content{&mcp.TextContent{Text: "No such issue."}}}, nil
		})
		s.AddTool(tool("strict", nil), func(context.Context, *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidParams, Message: "A title is required."}
		})
		s.AddTool(tool("broken", nil), func(context.Context, *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return nil, errors.New("the disk is full")
		})
	})
	server.Token, server.TokenFile = "old", filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(server.TokenFile, []byte("synthetic\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	unsigned, lost := server, server
	unsigned.Name, unsigned.TokenFile, unsigned.Token = "unsigned", "", "wrong"
	lost.Name, lost.URL = "lost", "http://127.0.0.1:1/mcp"
	missing := Server{Name: "missing", URL: server.URL, TokenFile: "/nowhere"}

	s := Open(t.Context(), []Server{lost, server, unsigned, missing})
	defer s.Close()
	if s.Problems["lost"] != "it could not be reached" || s.Problems["unsigned"] != "it did not accept the sign-in" || s.Problems["missing"] == "" {
		t.Fatal(s.Problems)
	}
	if s.Problems["test"] != "" || len(s.Tools) != 5 {
		t.Fatal("the others must not keep this one from working", s.Problems, s.Tools)
	}
	call := func(name, args string) Result {
		t.Helper()
		tool, ok := s.Find("test__" + name)
		if !ok {
			t.Fatal("no tool", name)
		}
		result, err := tool.Call(t.Context(), jsontext.Value(args))
		if err != nil {
			t.Fatal(name, err)
		}
		return result
	}
	if got := call("echo", `{"a":1}`); got.Text != `heard {"a":1}` || got.Failed || got.Cut {
		t.Fatal(got)
	}
	if got := call("long", `{}`); !got.Cut || len(got.Text) > resultBytes || !strings.HasSuffix(got.Text, "é") {
		t.Fatal("cut to", len(got.Text))
	}
	if got := call("fail", `{}`); !got.Failed || got.Text != "No such issue." {
		t.Fatal(got)
	}
	// A server that turns a call down has answered, and the model can correct
	// the call. After any other error nobody knows what the tool did.
	if got := call("strict", `{}`); !got.Failed || got.Text != "A title is required." {
		t.Fatal(got)
	}
	broken, _ := s.Find("test__broken")
	if got, err := broken.Call(t.Context(), jsontext.Value(`{}`)); err != ErrNoAnswer {
		t.Fatal(got, err)
	}
}

func TestPicturesInAResult(t *testing.T) {
	pictureOf := func(width int) []byte {
		var b bytes.Buffer
		if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, width, 2))); err != nil {
			t.Fatal(err)
		}
		return b.Bytes()
	}
	asImage := func(data []byte) mcp.Content { return &mcp.ImageContent{Data: data, MIMEType: "image/png"} }
	asFile := func(mime string, data []byte) mcp.Content {
		return &mcp.EmbeddedResource{Resource: &mcp.ResourceContents{URI: "file:///a", MIMEType: mime, Blob: data}}
	}
	result := func(content ...mcp.Content) Result { return resultOf(&mcp.CallToolResult{Content: content}) }

	got := result(&mcp.TextContent{Text: "Two:"}, asImage(pictureOf(3)), asFile("image/png", pictureOf(4)), asImage(pictureOf(3)))
	if len(got.Pictures) != 2 || got.Pictures[0].Size != image.Pt(3, 2) || !bytes.Equal(got.Pictures[1].Data, pictureOf(4)) {
		t.Fatalf("%+v", got)
	}
	one, two := got.Pictures[0].ID, got.Pictures[1].ID
	if want := "Two:\n\n(Picture " + one + ")\n\n(Picture " + two + ")\n\n(Picture " + one + ")"; got.Text != want || one == two {
		t.Fatal(got.Text)
	}
	if again := result(asImage(pictureOf(3))); again.Pictures[0].ID != one {
		t.Error("the same picture has another ID", again.Pictures[0].ID)
	}

	// Whatever the server calls it, only what is a picture counts as one.
	got = result(asImage([]byte("<svg onload=alert(1)>")), asFile("application/zip", pictureOf(3)), &mcp.AudioContent{Data: pictureOf(3), MIMEType: "image/png"})
	if len(got.Pictures) != 0 || !strings.Contains(got.Text, "can't open") || !strings.Contains(got.Text, "A file") || !strings.Contains(got.Text, "A sound") {
		t.Errorf("%+v", got)
	}

	var many []mcp.Content
	for i := range maxPictures + 1 {
		many = append(many, asImage(pictureOf(i+1)))
	}
	if got := result(many...); len(got.Pictures) != maxPictures || !strings.HasSuffix(got.Text, "too much for one result.)") {
		t.Errorf("%d pictures, %s", len(got.Pictures), got.Text)
	}
	large := append(pictureOf(3), make([]byte, pictureBytes)...)
	if got := result(asImage(large), asImage(pictureOf(3))); len(got.Pictures) != 1 || !bytes.Equal(got.Pictures[0].Data, pictureOf(3)) {
		t.Errorf("%d pictures, %s", len(got.Pictures), got.Text)
	}
}

// The largest pictures of a result fit through the connection.
func TestLargePictures(t *testing.T) {
	var small bytes.Buffer
	if err := png.Encode(&small, image.NewGray(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	large := append(small.Bytes(), make([]byte, pictureBytes-small.Len())...)
	server := serve(t, func(s *mcp.Server) {
		s.AddTool(tool("picture", nil), func(context.Context, *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.ImageContent{Data: large, MIMEType: "image/png"}}}, nil
		})
	})
	s := Open(t.Context(), []Server{server})
	defer s.Close()
	got, err := s.Tools[0].Call(t.Context(), jsontext.Value(`{}`))
	if err != nil || len(got.Pictures) != 1 || !bytes.Equal(got.Pictures[0].Data, large) {
		t.Fatal(err, len(got.Pictures), got.Text)
	}
}

// A server with an older version of the protocol gives out sessions, and forgets them
// when it is started again.
func TestServerThatForgotTheSession(t *testing.T) {
	var starts, calls atomic.Int32
	var down, holds, breaks atomic.Bool
	held, release := make(chan bool), make(chan bool)
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		const header = "Mcp-Session-Id"
		var in struct {
			ID     jsontext.Value `json:"id"`
			Method string         `json:"method"`
		}
		_ = json.UnmarshalRead(r.Body, &in)
		session := fmt.Sprint(starts.Load())
		result := ""
		switch {
		case r.Method == http.MethodGet: // For the rest of an answer.
			w.WriteHeader(http.StatusNotFound)
			return
		case r.Method != http.MethodPost:
			return
		case down.Load():
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		case in.Method == "initialize":
			w.Header().Set(header, session)
			result = `{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"old","version":"1"}}`
		case in.Method == "server/discover":
			w.WriteHeader(http.StatusBadRequest)
			return
		case r.Header.Get(header) != session:
			w.WriteHeader(http.StatusNotFound)
			return
		case in.Method == "tools/list":
			result = `{"tools":[{"name":"get","inputSchema":{"type":"object"}}]}`
		case in.Method == "tools/call":
			calls.Add(1)
			if holds.Swap(false) {
				w.Header().Set("Content-Type", "application/json")
				w.(http.Flusher).Flush()
				held <- true
				<-release
			}
			if breaks.Swap(false) {
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "id: 1\nretry: 1\ndata:\n\n")
				return
			}
			result = `{"content":[{"type":"text","text":"start ` + session + `"}]}`
		default:
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"jsonrpc":"2.0","id":%s,"result":%s}`, in.ID, result)
	}))
	defer web.Close()
	s := Open(t.Context(), []Server{{Name: "old", URL: web.URL}})
	defer s.Close()
	tool, ok := s.Find("old__get")
	if !ok {
		t.Fatal(s.Problems)
	}
	check := func(want string, count int32) {
		t.Helper()
		got, err := tool.Call(t.Context(), jsontext.Value(`{}`))
		if got.Text != want || (err != nil) != (want == "") || calls.Load() != count {
			t.Fatalf("%q, %v after %d calls", got.Text, err, calls.Load())
		}
	}
	check("start 0", 1)
	starts.Add(1)
	check("start 1", 2)
	down.Store(true)
	check("", 2)
	starts.Add(1)
	down.Store(false)
	check("start 2", 3)

	// The session can be closed before the call ends that was turned down for it.
	starts.Add(1)
	if _, err := tool.line.call(slow{t.Context()}, &mcp.CallToolParams{Name: "get"}); err != nil || calls.Load() != 4 {
		t.Fatalf("%v after %d calls", err, calls.Load())
	}

	// That also ends another call, which the server may have run. It is not repeated.
	defer close(release)
	holds.Store(true)
	other := make(chan error, 1)
	go func() {
		_, err := tool.Call(t.Context(), jsontext.Value(`{}`))
		other <- err
	}()
	<-held
	starts.Add(1)
	check("start 4", 6)
	if err := <-other; err != ErrNoAnswer || calls.Load() != 6 {
		t.Fatalf("%v after %d calls", err, calls.Load())
	}

	// Nor is one whose answer broke off before the server forgot the session.
	breaks.Store(true)
	check("", 7)
	check("start 4", 8)
}

// slow lets everything else go first whenever someone asks whether it has ended.
type slow struct{ context.Context }

func (s slow) Err() error {
	time.Sleep(5 * time.Millisecond)
	return s.Context.Err()
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// A mistake in the code that talks to one server must not end Folio, nor keep
// the other servers from working.
func TestPanicWhileConnecting(t *testing.T) {
	server := serve(t, func(s *mcp.Server) { s.AddTool(tool("echo", nil), answering("heard ")) })
	faulty := Server{Name: "faulty", URL: server.URL, Token: "synthetic", Header: "X-Faulty"}
	working := wires
	t.Cleanup(func() { wires = working })
	wires = roundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("X-Faulty") != "" {
			panic("a mistake in Folio")
		}
		return working.RoundTrip(r)
	})
	s := Open(t.Context(), []Server{faulty, server})
	defer s.Close()
	if s.Problems["faulty"] != "it could not be reached" || s.Problems["test"] != "" || len(s.Tools) != 1 || panics.Swap(0) != 1 {
		t.Fatal(s.Problems, s.Tools)
	}
}

func TestToolsOnManyPages(t *testing.T) {
	server := serve(t, func(s *mcp.Server) {
		for i := range 12 {
			s.AddTool(tool(fmt.Sprint("tool", i), nil), answering(""))
		}
	}, &mcp.ServerOptions{PageSize: 1})
	s := Open(t.Context(), []Server{server})
	defer s.Close()
	if len(s.Tools) != 12 || len(s.Problems) > 0 {
		t.Fatal(len(s.Tools), s.Problems)
	}
}

func TestTooManyTools(t *testing.T) {
	server := serve(t, func(s *mcp.Server) {
		for i := range maxTools + 5 {
			s.AddTool(tool("tool"+strings.Repeat("x", i), nil), answering(""))
		}
	}, &mcp.ServerOptions{PageSize: 7})
	s := Open(t.Context(), []Server{server})
	defer s.Close()
	if len(s.Tools) != maxTools || !strings.Contains(s.Problems["test"], "more tools") {
		t.Fatal(len(s.Tools), s.Problems)
	}
	names := map[string]bool{}
	for _, tool := range s.Tools {
		names[tool.Name] = true
	}
	if len(names) != maxTools {
		t.Fatal("two tools have the same name")
	}
}

// A redirect could take the token to someone else.
func TestRedirect(t *testing.T) {
	var reached []string
	elsewhere := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = append(reached, r.Header.Get("Authorization"))
	}))
	defer elsewhere.Close()
	server := httptest.NewServer(http.RedirectHandler(elsewhere.URL, http.StatusTemporaryRedirect))
	defer server.Close()
	s := Open(t.Context(), []Server{{Name: "moved", URL: server.URL, Token: "synthetic"}})
	defer s.Close()
	if s.Problems["moved"] == "" || slices.Contains(reached, "Bearer synthetic") || len(reached) > 0 {
		t.Fatal(s.Problems, reached)
	}
}

func TestCustomDialerIgnoresEnvProxy(t *testing.T) {
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("request must not use environment proxy when DialContext is set")
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer proxy.Close()
	t.Setenv("HTTP_PROXY", proxy.URL)
	t.Setenv("HTTPS_PROXY", proxy.URL)
	t.Setenv("NO_PROXY", "")

	var dialed atomic.Int32
	_, _, _, _ = connect(t.Context(), Server{
		Name: "custom",
		URL:  "http://mcp.invalid/mcp",
		DialContext: func(context.Context, string, string) (net.Conn, error) {
			dialed.Add(1)
			return nil, errUnreachable
		},
	})
	if dialed.Load() == 0 {
		t.Fatal("expected custom DialContext to be invoked directly")
	}
}

func TestBoundedReadExactLimit(t *testing.T) {
	// Exactly at limit succeeds.
	exact := &bounded{ReadCloser: io.NopCloser(strings.NewReader("1234")), left: 4}
	buf := make([]byte, 4)
	if n, err := exact.Read(buf); err != nil || n != 4 {
		t.Fatalf("first read: n=%d err=%v", n, err)
	}
	if n, err := exact.Read(buf); !errors.Is(err, io.EOF) || n != 0 {
		t.Fatalf("expected EOF at exact limit, got n=%d err=%v", n, err)
	}
	// One byte over limit fails.
	over := &bounded{ReadCloser: io.NopCloser(strings.NewReader("12345")), left: 4}
	if n, err := over.Read(buf); err != nil || n != 4 {
		t.Fatalf("first read over: n=%d err=%v", n, err)
	}
	if _, err := over.Read(buf); err == nil || errors.Is(err, io.EOF) {
		t.Fatalf("expected size error over limit, got %v", err)
	}
}

func TestLineDoesNotReconnectAfterClose(t *testing.T) {
	var dialed atomic.Int32
	l := &line{
		server: Server{
			Name: "closed",
			URL:  "http://mcp.invalid/mcp",
			DialContext: func(context.Context, string, string) (net.Conn, error) {
				dialed.Add(1)
				return nil, errUnreachable
			},
		},
	}
	l.close()
	if _, err := l.current(t.Context(), nil); !errors.Is(err, errUnreachable) {
		t.Fatalf("expected errUnreachable after close, got %v", err)
	}
	if dialed.Load() != 0 {
		t.Fatalf("must not dial after close, dialed=%d", dialed.Load())
	}
}

func TestSignIn(t *testing.T) {
	for _, c := range []struct {
		server      Server
		name, value string
	}{
		{Server{}, "", ""},
		{Server{Token: " abc "}, "Authorization", "Bearer abc"},
		{Server{Token: "Bearer abc"}, "Authorization", "Bearer abc"},
		{Server{Token: "abc", Header: "x-api-key"}, "X-Api-Key", "abc"},
		{Server{Token: "Basic abc", Header: "Authorization"}, "Authorization", "Basic abc"},
	} {
		if name, value, err := c.server.signIn(); err != nil || name != c.name || value != c.value {
			t.Errorf("%+v: %s: %s, %v", c.server, name, value, err)
		}
	}
}
