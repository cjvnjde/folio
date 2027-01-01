package mcpclient

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"image"
	"io"
	"log"
	"net/http"
	"regexp"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"folio/internal/offset"
	"folio/internal/picture"
)

// What a server may cost. Everything that it sends ends up in the request to the
// model, or could keep Folio waiting.
const (
	connectTimeout = 15 * time.Second // with the list of its tools
	callTimeout    = time.Minute
	bodyBytes      = 16 << 20 // of one HTTP response, with its pictures in Base64
	resultBytes    = 16 << 10
	maxPictures    = 8 // of one result
	pictureBytes   = 8 << 20
	maxTools       = 80 // of all servers together
	toolBytes      = 16 << 10
	allToolBytes   = 96 << 10
	noteBytes      = 1 << 10 // of the description of a tool
)

// Session is a connection to the servers of one message.
type Session struct {
	Tools []Tool
	// Abouts describes the servers that answered, by their name.
	Abouts map[string]About
	// Problems says what is wrong with a server, by its name.
	Problems map[string]string
	open     []*line
	size     int // of the tools, in bytes
}

// OfferedTool summarizes a tool that a server advertises, for display in Settings.
type OfferedTool struct {
	Name        string
	Description string
	ReadOnly    bool
}

// About is what a server says about itself. It is data, as all that it sends.
type About struct {
	Text    string
	Tools   []string      // the names of all that it offers
	Offered []OfferedTool // details of each offered tool
}

// Tool is one that a server offers.
type Tool struct {
	// Name is the one that the model sees. It starts with the server.
	Name string
	// Server and Own are the names that the owner sees. A title is not among
	// them: the server can write anything there.
	Server, Own string
	// About is what the server says about the tool, and Description that for the
	// model.
	About, Description string
	Schema             jsontext.Value
	// Asks tells whether the owner has to agree to each call.
	Asks bool
	// ReadOnly tells whether the tool only reads and can run alongside other reads.
	ReadOnly bool

	line *line
}

// Open connects to servers and asks for their tools, all at the same time. One
// that can't be used has a problem and no tools.
func Open(ctx context.Context, servers []Server) *Session {
	s := &Session{Abouts: map[string]About{}, Problems: map[string]string{}}
	s.Add(ctx, servers)
	return s
}

// Add connects to more servers.
func (s *Session) Add(ctx context.Context, servers []Server) {
	type answer struct {
		session   *mcp.ClientSession
		tools     []*mcp.Tool
		closeIdle func()
		err       error
	}
	answers := make([]answer, len(servers))
	var wait sync.WaitGroup
	for i, server := range servers {
		wait.Go(func() {
			a := &answers[i]
			a.session, a.tools, a.closeIdle, a.err = connect(ctx, server)
		})
	}
	wait.Wait()
	for i, a := range answers {
		server := servers[i]
		line := &line{server: server, session: a.session, closeIdle: a.closeIdle}
		if a.session != nil || a.closeIdle != nil {
			s.open = append(s.open, line)
		}
		if a.err != nil {
			s.Problems[server.Name] = a.err.Error()
			continue
		}
		s.Abouts[server.Name] = about(a.session, a.tools)
		left := 0
		for _, offered := range a.tools {
			tool, ok := server.tool(offered)
			tool.line = line
			cost := len(tool.Name) + len(tool.Description) + len(tool.Schema)
			if !ok || cost > toolBytes || s.size+cost > allToolBytes || len(s.Tools) == maxTools {
				left++
				continue
			}
			if _, taken := s.Find(tool.Name); taken {
				tool.Name = shortName(tool.Name, tool.Own)
			}
			s.size += cost
			s.Tools = append(s.Tools, tool)
		}
		if left > 0 {
			s.Problems[server.Name] = "it offers more tools than fit, so some are missing"
		}
	}
}

// about reads what a server said when it signed Folio in.
func about(session *mcp.ClientSession, offered []*mcp.Tool) About {
	var a About
	if hello := session.InitializeResult(); hello != nil {
		a.Text = hello.Instructions
		if info := hello.ServerInfo; info != nil {
			a.Text = cmp.Or(info.Description, a.Text, info.Title)
		}
	}
	a.Text = strings.ToValidUTF8(strings.Join(strings.Fields(a.Text), " "), "�")
	for _, t := range offered {
		a.Tools = append(a.Tools, t.Name)
		desc := strings.ToValidUTF8(strings.Join(strings.Fields(cmp.Or(t.Description, t.Title)), " "), "")
		if len(desc) > 240 {
			desc = offset.Left(desc, 240) + "…"
		}
		a.Offered = append(a.Offered, OfferedTool{
			Name:        t.Name,
			Description: desc,
			ReadOnly:    onlyReads(t),
		})
	}
	return a
}

// Find is the tool with a name that the model used.
func (s *Session) Find(name string) (Tool, bool) {
	if s == nil {
		return Tool{}, false
	}
	at := slices.IndexFunc(s.Tools, func(t Tool) bool { return t.Name == name })
	if at < 0 {
		return Tool{}, false
	}
	return s.Tools[at], true
}

// Close ends the connections. It does not wait for a server that is slow to say goodbye.
func (s *Session) Close() {
	if s == nil {
		return
	}
	for _, line := range s.open {
		go func() {
			defer survive("MCP server", func() {})
			line.close()
		}()
	}
}

// line is the connection to a server, for all its tools.
type line struct {
	server    Server
	mu        sync.Mutex
	session   *mcp.ClientSession
	closeIdle func()
	closed    bool
}

// call runs a tool. A server that was started again since doesn't know the session,
// and says so instead of running it. Then it can run in a new session.
func (l *line) call(ctx context.Context, params *mcp.CallToolParams) (*mcp.CallToolResult, error) {
	session, err := l.current(ctx, nil)
	if err != nil {
		return nil, err
	}
	var arrived atomic.Bool
	answer, err := session.CallTool(context.WithValue(ctx, arrivedKey{}, &arrived), params)
	if !errors.Is(err, mcp.ErrSessionMissing) {
		return answer, err
	}
	next, failed := l.current(ctx, session)
	// The answer to another call can have closed the session. Nobody knows then how far
	// this one came.
	if failed != nil || arrived.Load() {
		return nil, err
	}
	return next.CallTool(ctx, params)
}

// arrivedKey is for what a call wants to know from its transport: whether the server
// can have run it. The error doesn't tell, because the session is closed at the same
// moment.
type arrivedKey struct{}

// current is the session, or a new one in place of the lost one.
func (l *line) current(ctx context.Context, lost *mcp.ClientSession) (_ *mcp.ClientSession, err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return nil, errUnreachable
	}
	if l.session == nil || l.session == lost {
		oldSession, oldClose := l.session, l.closeIdle
		var next *mcp.ClientSession
		var closeIdle func()
		next, _, closeIdle, err = connect(ctx, l.server)
		if oldSession != nil && oldSession != next {
			_ = oldSession.Close()
		}
		if oldClose != nil {
			oldClose()
		}
		l.session, l.closeIdle = next, closeIdle
	}
	return l.session, err
}

func (l *line) close() {
	l.mu.Lock()
	l.closed = true
	session, closeIdle := l.session, l.closeIdle
	l.session, l.closeIdle = nil, nil
	l.mu.Unlock()
	if session != nil {
		session.Close()
	}
	if closeIdle != nil {
		closeIdle()
	}
}

// panics counts those that survive caught. A test looks at it, because a mistake
// in Folio must not pass for a server that is down there.
var panics atomic.Int32

// survive keeps a panic from ending Folio: the code here reads whatever a server
// sends. It logs the panic with its stack, and failed says what becomes of the
// work that it stopped. Call it with defer.
func survive(what string, failed func()) {
	r := recover()
	if r == nil {
		return
	}
	panics.Add(1)
	log.Printf("%s: panic: %v\n%s", what, r, debug.Stack())
	failed()
}

func connect(ctx context.Context, server Server) (session *mcp.ClientSession, tools []*mcp.Tool, closeIdle func(), err error) {
	// The session stays, so that Close ends it.
	defer survive("MCP server "+server.Name, func() { tools, err = nil, errUnreachable })
	ctx, cancel := context.WithTimeout(ctx, connectTimeout)
	defer cancel()
	name, value, err := server.signIn()
	if err != nil {
		return nil, nil, nil, err
	}
	base := wires
	if server.DialContext != nil {
		t := http.DefaultTransport.(*http.Transport).Clone()
		t.Proxy = nil
		t.ResponseHeaderTimeout = callTimeout
		t.DialContext = server.DialContext
		base = t
		closeIdle = t.CloseIdleConnections
	}
	wire := &transport{name: name, value: value, base: base}
	client := mcp.NewClient(&mcp.Implementation{Name: "folio", Title: "Folio", Version: "1"}, &mcp.ClientOptions{
		// None of the ways in which a server could ask something of the owner's
		// model or of the owner.
		Capabilities:   &mcp.ClientCapabilities{},
		MultiRoundTrip: &mcp.MultiRoundTripOptions{Disabled: true},
	})
	session, err = client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint: server.URL, MaxRetries: 1, DisableStandaloneSSE: true, MaxEventSize: bodyBytes,
		HTTPClient: &http.Client{
			Transport: wire,
			// A redirect could take the token and the notes somewhere else.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil)
	if err != nil {
		if closeIdle != nil {
			closeIdle()
			closeIdle = nil
		}
		return nil, nil, nil, wire.problem()
	}
	params := &mcp.ListToolsParams{}
	for len(tools) <= maxTools { // With one more, the owner learns that some are missing.
		list, err := session.ListTools(ctx, params)
		if err != nil {
			return session, nil, closeIdle, wire.problem()
		}
		tools = append(tools, list.Tools...)
		if params.Cursor = list.NextCursor; params.Cursor == "" {
			break
		}
	}
	return session, tools, closeIdle, nil
}

// wires are the connections of all sessions. A server that answers with JSON
// sends nothing before a call is done, not even headers.
var wires = func() http.RoundTripper {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.ResponseHeaderTimeout = callTimeout
	return t
}()

// transport signs requests in and bounds the answers.
type transport struct {
	name, value string
	base        http.RoundTripper
	refused     atomic.Bool
}

func (t *transport) RoundTrip(req *http.Request) (*http.Response, error) {
	if t.name != "" {
		req = req.Clone(req.Context())
		req.Header.Set(t.name, t.value)
	}
	// Later requests of a call only ask for the rest of its answer. They are no POST.
	arrived, ok := req.Context().Value(arrivedKey{}).(*atomic.Bool)
	ok = ok && req.Method == http.MethodPost
	if ok {
		arrived.Store(true)
	}
	res, err := t.base.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	if ok && res.StatusCode == http.StatusNotFound {
		arrived.Store(false)
	}
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		t.refused.Store(true)
	}
	res.Body = &bounded{ReadCloser: res.Body, left: bodyBytes}
	return res, nil
}

var errUnreachable = errors.New("it could not be reached")

// problem is why a server can't be used. The error itself can have parts of the
// address or of the answer, which are no use to the owner.
func (t *transport) problem() error {
	if t.refused.Load() {
		return errors.New("it did not accept the sign-in")
	}
	return errUnreachable
}

type bounded struct {
	io.ReadCloser
	left int
}

func (b *bounded) Read(p []byte) (int, error) {
	if b.left <= 0 {
		var extra [1]byte
		n, err := b.ReadCloser.Read(extra[:])
		if n > 0 {
			return 0, errors.New("the answer is too long")
		}
		if err != nil {
			return 0, err
		}
		return 0, io.EOF
	}
	n, err := b.ReadCloser.Read(p[:min(len(p), b.left)])
	b.left -= n
	return n, err
}

// tool describes a tool for the model. It is false for one that no model could call.
func (s Server) tool(t *mcp.Tool) (Tool, bool) {
	schema, err := json.Marshal(t.InputSchema, json.Deterministic(true))
	if err != nil {
		return Tool{}, false
	}
	var object struct {
		Type       string         `json:"type"`
		Properties jsontext.Value `json:"properties"`
	}
	if json.Unmarshal(schema, &object) != nil || object.Type != "object" {
		return Tool{}, false
	}
	if object.Properties == nil {
		schema = []byte(`{"type":"object","properties":{}}`)
	}
	about := strings.TrimSpace(cmp.Or(t.Description, t.Title))
	if len(about) > noteBytes {
		about = offset.Left(about, noteBytes) + "…"
	}
	readOnly := onlyReads(t)
	return Tool{
		Name: modelName(s.Name, t.Name), Server: s.Name, Own: t.Name, Schema: schema,
		About: about, Description: "Tool of the MCP server " + s.Name + ". " + about,
		Asks: !slices.Contains(s.Allow, t.Name) && !readOnly, ReadOnly: readOnly,
	}, true
}

var otherSigns = regexp.MustCompile(`[^A-Za-z0-9_-]`)

// longestName is what providers take for the name of a function.
const longestName = 64

func modelName(server, own string) string {
	name := server + "__" + otherSigns.ReplaceAllString(own, "_")
	if len(name) > longestName {
		return shortName(name, own)
	}
	return name
}

// shortName makes a name of its own out of one that is too long or taken.
func shortName(name, own string) string {
	sum := sha256.Sum256([]byte(own))
	end := "_" + hex.EncodeToString(sum[:4])
	return name[:min(len(name), longestName-len(end))] + end
}

// onlyReads tells whether a tool can run without asking the owner. The only one
// who knows is the server, and what it says is a hint that nobody checks. So the
// hint counts only as long as nothing else speaks against it: neither the
// server's own other hint nor the name of the tool.
func onlyReads(t *mcp.Tool) bool {
	hints := t.Annotations
	if hints == nil || !hints.ReadOnlyHint || hints.DestructiveHint != nil && *hints.DestructiveHint {
		return false
	}
	return !slices.ContainsFunc(words(t.Name), func(word string) bool { return slices.Contains(changing, word) })
}

// changing are words in the name of a tool that does more than read. A wrong
// guess costs the owner one click.
var changing = strings.Fields(`
	add append apply approve archive assign book buy call cancel change clear close
	commit complete copy create delete deploy disable do edit empty enable exec execute
	fork grant import insert invite invoke kill make mark merge modify move mutate mutation order
	patch pay post publish purge push put rebase reject release remove rename replace reply
	reset resolve restart restore revert revoke run save schedule script send set share
	shell sql start stop submit subscribe sync terminate transfer transition trigger
	turn unassign undo unsubscribe update upload upsert write`)

// words splits a name such as "createIssue" or "issue-create".
func words(name string) []string {
	var b strings.Builder
	before := ' '
	for _, r := range name {
		if !unicode.IsLetter(r) {
			r = ' '
		} else if unicode.IsUpper(r) && unicode.IsLower(before) {
			b.WriteRune(' ')
		}
		b.WriteRune(unicode.ToLower(r))
		before = r
	}
	return strings.Fields(b.String())
}

// Result is what a server returned. All of it is data.
type Result struct {
	// Text names each of the Pictures where the server sent it.
	Text     string
	Pictures []Picture
	// Failed tells that the tool reports a mistake.
	Failed bool
	// Cut tells that there was more.
	Cut bool
}

// Picture is a PNG, JPEG, GIF or WebP that a server sent.
type Picture struct {
	// ID comes from the content, so the same picture has the same one in every result.
	ID   string
	Data []byte
	Size image.Point // as it is shown
}

// ErrNoAnswer is for a call that can have been done all the same.
var ErrNoAnswer = errors.New("the server did not answer")

// Call runs the tool. Its arguments are a JSON object.
func (t Tool) Call(ctx context.Context, args jsontext.Value) (Result, error) {
	ctx, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	var result Result
	answer, err := t.line.call(ctx, &mcp.CallToolParams{Name: t.Own, Arguments: args})
	switch {
	case err != nil:
		reason, ok := refusal(err)
		if !ok {
			return Result{}, ErrNoAnswer
		}
		result = Result{Text: reason, Failed: true}
	case answer.NeedsInput():
		return Result{Text: "The tool asks for more input, which Folio can't give.", Failed: true}, nil
	default:
		result = resultOf(answer)
	}
	if len(result.Text) > resultBytes {
		result.Text, result.Cut = offset.Left(result.Text, resultBytes), true
	}
	return result, nil
}

// refusal is what a server says when it turns a call down as it is written, for
// example because an argument is missing. That is an answer, and the model can
// correct the call. Only the codes that JSON-RPC has for a request that was not
// carried out count: after any other error nobody knows how far the tool came.
func refusal(err error) (string, bool) {
	answer, ok := errors.AsType[*jsonrpc.Error](err)
	if !ok {
		return "", false
	}
	switch answer.Code {
	case jsonrpc.CodeParseError, jsonrpc.CodeInvalidRequest, jsonrpc.CodeMethodNotFound, jsonrpc.CodeInvalidParams:
		text := strings.TrimSpace(strings.ToValidUTF8(answer.Message, "�"))
		return cmp.Or(text, "The server did not accept the call."), true
	}
	return "", false
}

func resultOf(answer *mcp.CallToolResult) Result {
	r := Result{Failed: answer.IsError}
	var parts []string
	for _, content := range answer.Content {
		switch c := content.(type) {
		case *mcp.TextContent:
			parts = append(parts, c.Text)
		case *mcp.ResourceLink:
			parts = append(parts, strings.TrimSpace(cmp.Or(c.Title, c.Name)+" "+c.URI))
		case *mcp.ImageContent:
			parts = append(parts, r.take(c.Data))
		case *mcp.EmbeddedResource:
			switch {
			case c.Resource != nil && c.Resource.Text != "":
				parts = append(parts, c.Resource.Text)
			case c.Resource != nil && strings.HasPrefix(c.Resource.MIMEType, "image/"):
				parts = append(parts, r.take(c.Resource.Blob))
			default:
				parts = append(parts, "(A file, which Folio doesn't show.)")
			}
		default:
			parts = append(parts, "(A sound, which Folio doesn't play.)")
		}
	}
	text := strings.TrimSpace(strings.Join(parts, "\n\n"))
	if text == "" && answer.StructuredContent != nil {
		if data, err := json.Marshal(answer.StructuredContent); err == nil {
			text = string(data)
		}
	}
	r.Text = strings.ToValidUTF8(text, "�")
	return r
}

// take adds a picture to the result, and returns what stands in the text for it.
func (r *Result) take(data []byte) string {
	size := picture.Size(bytes.NewReader(data))
	if size == (image.Point{}) {
		return "(A picture that Folio can't open.)"
	}
	sum := sha256.Sum256(data)
	id, all := hex.EncodeToString(sum[:4]), len(data)
	for _, p := range r.Pictures {
		if p.ID == id {
			return "(Picture " + id + ")"
		}
		all += len(p.Data)
	}
	if len(r.Pictures) == maxPictures || all > pictureBytes {
		return "(Another picture. It is too much for one result.)"
	}
	r.Pictures = append(r.Pictures, Picture{id, data, size})
	return "(Picture " + id + ")"
}
