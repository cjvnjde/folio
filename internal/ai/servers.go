package ai

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
	"unicode"

	"folio/internal/mcpclient"
	"folio/internal/tools"
)

// Other MCP servers. The owner sets them up, and the model learns with each message
// of a chat or a comment which there are and what they say about themselves. It opens one when it
// needs it, and gets its tools for that message only. One that the owner mentions
// with "@" is open from the start.
//
// Unlike a change in the workspace, a call can't be checked, held back until the
// answer is done or undone. An owner who wants that agrees to each one that may
// change something, unless they allowed the tool in the setting.

// What a message may use of all servers together.
const (
	shownCallBytes   = 2 << 10 // of the arguments that the chat keeps to show
	maxServersInChat = 4       // that a message can mention
	introductions    = 6 << 10 // of what the model learns about all of them
	longestAbout     = 300
	meetAgain        = 10 * time.Minute
)

// outside is the part of a run that has to do with other MCP servers.
type outside struct {
	servers   []mcpclient.Server // that the run can open
	mentioned []mcpclient.Server // that are open from the start
	session   *mcpclient.Session
	// abouts is what they said about themselves so far, and met notes what they say now.
	abouts map[string]mcpclient.About
	met    func(*mcpclient.Session)
	permit func(context.Context, ServerQuestion) (bool, error)
	calls  []ServerCall
	away   bool // the owner did not answer a question
	// received are the pictures that they sent, the oldest first.
	received []received
}

// offered is a server as the model learns about it.
type offered struct {
	Name  string `json:"name"`
	About string `json:"about,omitempty"`
	Tools string `json:"tools,omitempty"`
	Open  bool   `json:"open,omitzero"`
}

var errNoOwner = errors.New("the owner did not answer")

// openServer gets the tools of a server. The work does it: use in tools.go.
var openServer = tools.Define(tools.Tool{
	Name:        "open_server",
	Description: "Get the tools of one of servers, for this message.",
	Activity:    "Connecting…", Needs: []tools.Scope{tools.Read},
}, func(_ *tools.Call, in struct {
	Name string `json:"name"`
}) (tools.Fields, error) {
	return tools.Fields{"server": in.Name}, nil
})

// mentioned are the servers that a request names.
func (s *Service) mentioned(q RunRequest) (list []mcpclient.Server, err error) {
	if len(q.Servers) == 0 {
		return nil, nil
	}
	if len(q.Servers) > maxServersInChat {
		return nil, errRequest
	}
	servers := s.activeServers()
	for i, name := range q.Servers {
		at := slices.IndexFunc(servers, func(server mcpclient.Server) bool { return server.Name == name })
		if at < 0 {
			return nil, requestError{400, "The MCP server " + name + " is not set up any more. Reload Folio."}
		}
		if slices.Contains(q.Servers[:i], name) {
			return nil, errRequest
		}
		list = append(list, servers[at])
	}
	return list, nil
}

// introduce gives a run the servers that it can open, with what is known of them.
func (s *Service) introduce(w *work, servers []mcpclient.Server) {
	s.mu.Lock()
	defer s.mu.Unlock()
	w.servers, w.abouts, w.met = servers, maps.Clone(s.abouts), s.meet
}

// meet notes what servers say about themselves.
func (s *Service) meet(session *mcpclient.Session) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.note(session)
}

// note is called with mu held.
func (s *Service) note(session *mcpclient.Session) {
	if s.abouts == nil {
		s.abouts = map[string]mcpclient.About{}
	}
	maps.Copy(s.abouts, session.Abouts)
}

// greet asks the servers that Folio doesn't know yet what they offer, so that the
// model can choose. Nothing waits for it.
func (s *Service) greet() {
	s.mu.Lock()
	defer s.mu.Unlock()
	strangers := slices.DeleteFunc(slices.Clone(s.servers), func(server mcpclient.Server) bool {
		_, ok := s.abouts[server.Name]
		return ok
	})
	if len(strangers) == 0 || s.closed || time.Since(s.greeted) < meetAgain {
		return
	}
	now := time.Now()
	s.greeted = now
	s.aside("MCP servers", func(ctx context.Context) {
		session := mcpclient.Open(ctx, strangers)
		defer session.Close()
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.greeted == now { // Else the owner changed the connections, and all are asked again.
			s.note(session)
		}
	})
}

// connect opens the servers that the message mentions, and tells the model about
// all. The answer comes also without one that can't be reached, and says so.
func (w *work) connect(ctx context.Context) {
	if len(w.mentioned) > 0 {
		w.connectTo(ctx, w.mentioned)
	}
	for _, server := range w.mentioned {
		if reason, ok := w.session.Problems[server.Name]; ok {
			w.in.Omissions = append(w.in.Omissions, "MCP server "+server.Name+": "+reason+".")
		}
	}
	for _, server := range w.servers {
		one, about := offered{Name: server.Name}, w.abouts[server.Name]
		if w.session != nil && about.Text == "" {
			about = w.session.Abouts[server.Name]
		}
		one.About = visible(shorten(about.Text, min(longestAbout, introductions/len(w.servers)/3)))
		if one.Open = w.isOpen(server.Name); !one.Open {
			one.Tools = visible(shorten(strings.Join(about.Tools, ", "), introductions/len(w.servers)/3*2))
		}
		w.offers = append(w.offers, one)
	}
	if w.in.Servers = w.offers; w.inChat() && w.target == nil {
		w.sendServers(w.hadBefore().servers)
	}
}

func (w *work) connectTo(ctx context.Context, servers []mcpclient.Server) {
	names := make([]string, len(servers))
	for i, server := range servers {
		names[i] = server.Name
	}
	w.report("Connecting to " + strings.Join(names, ", ") + "…")
	if w.session == nil {
		w.session = mcpclient.Open(ctx, servers)
	} else {
		w.session.Add(ctx, servers)
	}
	if w.met != nil {
		w.met(w.session)
	}
}

func (w *work) isOpen(server string) bool {
	if w.session == nil {
		return false
	}
	_, ok := w.session.Abouts[server]
	return ok
}

// openServer brings the tools of a server into the run.
func (w *work) openServer(ctx context.Context, name string) (tools.Fields, error) {
	at := slices.IndexFunc(w.servers, func(server mcpclient.Server) bool { return strings.EqualFold(server.Name, name) })
	if at < 0 {
		return nil, problem("not_found", "There is no such server. The names are in servers.")
	}
	name = w.servers[at].Name
	known := w.isOpen(name)
	if w.session != nil {
		_, tried := w.session.Problems[name]
		known = known || tried
	}
	if !known {
		if w.connectTo(ctx, w.servers[at:at+1]); ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	reason := w.session.Problems[name]
	if !w.isOpen(name) {
		return nil, problem("unavailable", name+" can't be used now: "+reason+". Say so if the owner needs it.")
	}
	own := []string{}
	for _, t := range w.session.Tools {
		if t.Server == name {
			own = append(own, t.Name)
		}
	}
	fields := tools.Fields{"server": name, "tools": own}
	if reason != "" {
		fields["note"] = reason
	}
	return fields, nil
}

func (w *work) serverSpecs() []toolSpec {
	if w.session == nil {
		return nil
	}
	var list []toolSpec
	for _, t := range w.session.Tools {
		list = append(list, toolSpec{Name: t.Name, Description: t.Description, Parameters: t.Schema})
	}
	return list
}

// runServerReadOnly executes a read-only MCP tool without touching shared run state.
// The caller records the returned ServerCall in deterministic order on the main goroutine.
func (w *work) runServerReadOnly(ctx context.Context, t mcpclient.Tool, raw string) (answered, error) {
	args := jsontext.Value(bytes.TrimSpace([]byte(raw)))
	if len(args) == 0 {
		args = jsontext.Value("{}")
	}
	if !args.IsValid() || args.Kind() != '{' || args.Compact() != nil {
		return answered{}, problem("invalid_arguments", "The arguments have to be a JSON object.")
	}
	call := ServerCall{Server: t.Server, Tool: t.Own, Arguments: shorten(string(args), shownCallBytes)}
	result, err := t.Call(ctx, args)
	if err != nil {
		call.Status = CallStatusUnknown
		if ctx.Err() != nil {
			return answered{server: &call}, ctx.Err()
		}
		return answered{server: &call}, problem("no_answer", "The server did not answer. The call can have been done all the same, so don't repeat one that changes something.")
	}
	if result.Failed {
		call.Status = CallStatusFailed
		return answered{server: &call}, problem("tool_failed", result.Text)
	}
	call.Status = CallStatusDone
	fields := tools.Fields{"server": t.Server, "result": result.Text}
	if result.Cut {
		fields["truncated"] = true
	}
	return answered{fields: fields, received: w.lookAt(result.Pictures, fields), server: &call}, nil
}

// callServer makes a call, after the owner agreed if they want to be asked.
func (w *work) callServer(ctx context.Context, t mcpclient.Tool, raw string) (answered, error) {
	args := jsontext.Value(bytes.TrimSpace([]byte(raw)))
	if len(args) == 0 {
		args = jsontext.Value("{}")
	}
	// Not one with the same name twice: the owner could see one value and the
	// server take the other.
	if !args.IsValid() || args.Kind() != '{' || args.Compact() != nil {
		return answered{}, problem("invalid_arguments", "The arguments have to be a JSON object.")
	}
	call := ServerCall{Server: t.Server, Tool: t.Own, Arguments: shorten(string(args), shownCallBytes)}
	record := func(status CallStatus) {
		call.Status = status
		w.calls = append(w.calls, call)
	}
	if t.Asks && w.owner.AskFirst {
		allowed, err := w.agree(ctx, t, args)
		if err != nil {
			return answered{}, err
		}
		if !allowed {
			record(CallStatusDeclined)
			if w.away {
				return answered{}, problem("declined", "The owner did not answer, so nothing was sent. Finish without it, and say what is not done.")
			}
			return answered{}, problem("declined", "The owner did not allow this. Nothing was sent. Don't try it in another way.")
		}
	}
	w.report(fmt.Sprintf("Using %s: %s…", t.Server, t.Own))
	if w.sending != nil {
		if err := w.sending(); err != nil {
			return answered{}, err
		}
	}
	result, err := t.Call(ctx, args)
	if err != nil {
		record(CallStatusUnknown)
		if ctx.Err() != nil {
			return answered{}, ctx.Err()
		}
		return answered{}, problem("no_answer", "The server did not answer. The call can have been done all the same, so don't repeat one that changes something.")
	}
	if result.Failed {
		record(CallStatusFailed)
		return answered{}, problem("tool_failed", result.Text)
	}
	record(CallStatusDone)
	fields := tools.Fields{"server": t.Server, "result": result.Text}
	if result.Cut {
		fields["truncated"] = true
	}
	return answered{fields: fields, received: w.lookAt(result.Pictures, fields)}, nil
}

// agree asks the owner. After a question without an answer nobody is there, so
// the rest of the message doesn't wait again.
func (w *work) agree(ctx context.Context, t mcpclient.Tool, args jsontext.Value) (bool, error) {
	if w.away || w.permit == nil {
		w.away = true
		return false, nil
	}
	shown := args.Clone()
	if err := shown.Indent(jsontext.WithIndent("  ")); err != nil {
		return false, err
	}
	allowed, err := w.permit(ctx, ServerQuestion{Server: t.Server, Tool: t.Own, Arguments: visible(string(shown))})
	if errors.Is(err, errNoOwner) {
		w.away = true
		return false, nil
	}
	return allowed, err
}

// visible writes out the characters that would hide a part of a text or show it
// in another order than it has.
func visible(text string) string {
	var b strings.Builder
	for _, r := range text {
		switch {
		case unicode.Is(unicode.Bidi_Control, r), r == 0x200B, r == 0x2060, r == 0xFEFF:
			fmt.Fprintf(&b, `\u%04x`, r)
		case r >= 0xE0000 && r <= 0xE007F:
			fmt.Fprintf(&b, `\U%08x`, r)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// outcomeOfCalls tells what a run did elsewhere before it failed. The chat keeps
// no failed messages, so this is the only place that says so.
func (w *work) outcomeOfCalls() string {
	var done []string
	for _, call := range w.calls {
		name := call.Server + ": " + call.Tool
		if (call.Status == CallStatusDone || call.Status == CallStatusUnknown) && !slices.Contains(done, name) {
			done = append(done, name)
		}
	}
	if len(done) == 0 {
		return ""
	}
	return " Already used: " + strings.Join(done, ", ") + "."
}
