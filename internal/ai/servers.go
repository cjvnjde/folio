package ai

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"

	"folio/internal/mcpclient"
	"folio/internal/tools"
)

// Other MCP servers. The owner sets them up, and a message that mentions one
// with "@" gives the assistant its tools, for that message only. Without a
// mention, no server hears of a message and no model hears of a server.
//
// Unlike a change in the workspace, a call can't be checked, held back until the
// answer is done or undone. So the owner agrees to each one that may change
// something, unless they allowed the tool in the setting.

// What a message may use of all servers together.
const (
	maxServerCalls   = 24
	serverBytes      = 96 << 10 // of results
	shownCallBytes   = 2 << 10  // of the arguments that the chat keeps to show
	maxServersInChat = 4
)

// outside is the part of a run that has to do with other MCP servers.
type outside struct {
	hasServers bool // the owner set some up
	mentioned  []mcpclient.Server
	session    *mcpclient.Session
	permit     func(context.Context, ServerQuestion) (bool, error)
	calls      []ServerCall
	received   int  // bytes
	away       bool // the owner did not answer a question
}

var errNoOwner = errors.New("the owner did not answer")

// mentioned are the servers that a request names.
func (s *Service) mentioned(q RunRequest) (list []mcpclient.Server, err error) {
	if len(q.Servers) == 0 {
		return nil, nil
	}
	if q.ThreadID != "" || len(q.Servers) > maxServersInChat {
		return nil, errRequest
	}
	for i, name := range q.Servers {
		at := slices.IndexFunc(s.servers, func(server mcpclient.Server) bool { return server.Name == name })
		if at < 0 {
			return nil, requestError{400, "The MCP server " + name + " is not set up any more. Reload Folio."}
		}
		if slices.Contains(q.Servers[:i], name) {
			return nil, errRequest
		}
		list = append(list, s.servers[at])
	}
	return list, nil
}

// connect opens the servers of the message. The answer comes also without one
// that can't be reached, and says so.
func (w *work) connect(ctx context.Context) {
	if len(w.mentioned) == 0 {
		return
	}
	for _, server := range w.mentioned {
		w.in.Servers = append(w.in.Servers, server.Name)
	}
	w.report("Connecting to " + strings.Join(w.in.Servers, ", ") + "…")
	w.session = mcpclient.Open(ctx, w.mentioned)
	for _, server := range w.mentioned {
		if reason, ok := w.session.Problems[server.Name]; ok {
			w.in.Omissions = append(w.in.Omissions, "MCP server "+server.Name+": "+reason+".")
		}
	}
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

// callServer makes a call, after the owner agreed if they have to.
func (w *work) callServer(ctx context.Context, t mcpclient.Tool, raw string) (tools.Fields, error) {
	if len(w.calls) >= maxServerCalls || w.received >= serverBytes {
		return nil, problem("budget", "There were enough calls to servers for one message. Answer with what you have.")
	}
	args := jsontext.Value(bytes.TrimSpace([]byte(raw)))
	if len(args) == 0 {
		args = jsontext.Value("{}")
	}
	// Not one with the same name twice: the owner could see one value and the
	// server take the other.
	if !args.IsValid() || args.Kind() != '{' || args.Compact() != nil {
		return nil, problem("invalid_arguments", "The arguments have to be a JSON object.")
	}
	call := ServerCall{Server: t.Server, Tool: t.Own, Arguments: shorten(string(args), shownCallBytes)}
	record := func(status CallStatus) {
		call.Status = status
		w.calls = append(w.calls, call)
	}
	if t.Asks {
		allowed, err := w.agree(ctx, t, args)
		if err != nil {
			return nil, err
		}
		if !allowed {
			record(CallStatusDeclined)
			if w.away {
				return nil, problem("declined", "The owner did not answer, so nothing was sent. Finish without it, and say what is not done.")
			}
			return nil, problem("declined", "The owner did not allow this. Nothing was sent. Don't try it in another way.")
		}
	}
	w.report(fmt.Sprintf("Using %s: %s…", t.Server, t.Own))
	result, err := t.Call(ctx, args)
	if err != nil {
		record(CallStatusUnknown)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, problem("no_answer", "The server did not answer. The call can have been done all the same, so don't repeat one that changes something.")
	}
	if left := serverBytes - w.received; len(result.Text) > left {
		result.Text, result.Cut = shorten(result.Text, left), true
	}
	w.received += len(result.Text)
	if result.Failed {
		record(CallStatusFailed)
		return nil, problem("tool_failed", result.Text)
	}
	record(CallStatusDone)
	fields := tools.Fields{"server": t.Server, "result": result.Text}
	if result.Cut {
		fields["truncated"] = true
	}
	return fields, nil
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
