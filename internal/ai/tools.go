package ai

import (
	"context"
	"encoding/json/v2"
	"errors"
	"log"
	"slices"
	"strings"

	"github.com/google/jsonschema-go/jsonschema"

	"folio/internal/offset"
	"folio/internal/tools"
)

// The assistant has the shared tools of internal/tools, and Own on top of them.
// Add a tool there, not here, unless an MCP client can't have it: contributing/tools.md.

// Own are the tools that only the assistant has.
var Own = []tools.Tool{resizeBlock}

// inComment are the tools with which a reply to a comment can change something.
var inComment = []string{"patch_note", "attach_file", "edit_canvas", resizeBlock.Name}

// The arguments that only the assistant's tools have.
var finalReply = map[string]*jsonschema.Schema{
	"finalReply": {Type: "string", Description: "Only with your last change: your short answer to the owner in Markdown. It ends your turn, so leave it out while something is left to do."},
}

// What a run may use, in bytes unless it says otherwise.
const (
	maxLookups     = 128       // calls
	leastRead      = 64 << 10  // of what the model reads, whatever its window. See readable.
	writtenBytes   = 256 << 10 // of what it writes, with the results of its changes
	reasoningBytes = 1 << 20
	mediaBytes     = 48 << 20 // of pictures and PDFs, counted each time that they are sent
	maxDocument    = 8 << 20  // of one PDF that a tool shows
	summaryBytes   = 4096
)

var (
	errCalls = errors.New("This request exceeds the AI call or context budget. Select a smaller passage or use fewer attachments or comments.")
	// The same for a task, whose owner reads it later and can change only the prompt.
	errTaskCalls = errors.New("This run had to read too much. Name the notes or the folder that it needs in the prompt, or make two tasks of it.")
	errVault     = errors.New("The assistant could not read the workspace. Nothing was applied.")
)

// tools are those that this run has now. A tool that belongs to a topic of the
// guide comes with it.
func (w *work) tools() []tools.Tool {
	return slices.DeleteFunc(append(tools.For(w.web), Own...), func(t tools.Tool) bool {
		if topic, ok := tools.TopicOf(t.Name); ok && !slices.Contains(w.topics, topic.Name) {
			return true
		}
		if w.target != nil {
			return !taskTool(t)
		}
		return !w.inChat() && t.Changes && !slices.Contains(inComment, t.Name)
	})
}

// tool finds one of them.
func (w *work) tool(name string) (tools.Tool, bool) {
	for _, t := range w.tools() {
		if t.Name == name {
			return t, true
		}
	}
	return tools.Tool{}, false
}

// learn notes that the model has a topic of the guide from now on. A chat keeps
// it for all messages that follow.
func (w *work) learn(topic string) {
	if !slices.Contains(w.topics, topic) {
		w.topics = append(slices.Clip(w.topics), topic)
	}
}

// inChat tells whether the run is a turn of the chat. A reply in a comment
// thread is about its passage alone.
func (w *work) inChat() bool { return w.ThreadID == "" }

// ends tells whether a tool can take the last answer along. After a drawing the
// model has to look at it first.
func ends(t tools.Tool) bool { return t.Changes && t.Name != "edit_canvas" }

func (w *work) toolSpecs() ([]toolSpec, error) {
	var list []toolSpec
	for _, t := range w.tools() {
		schema := t.Schema(nil)
		if ends(t) {
			schema = t.Schema(finalReply)
		}
		parameters, err := json.Marshal(schema)
		if err != nil {
			return nil, err
		}
		list = append(list, toolSpec{Name: t.Name, Description: t.Description, Parameters: parameters})
	}
	return append(list, w.serverSpecs()...), nil
}

// answered is what came of one call.
type answered struct {
	fields tools.Fields
	media  []tools.Media
	reply  string // the last answer to the owner, if the call has one
}

// use runs one call. Its problems are for the model to correct, and any other
// error ends the run.
func (w *work) use(ctx context.Context, call toolCall) (answered, error) {
	if w.lookups++; w.lookups > maxLookups {
		if w.target != nil {
			return answered{}, errCalls
		}
		return answered{}, problem("budget", "You used the tools as often as one message allows. Answer now with what you have, and say what is missing.")
	}
	if w.writtenBytes += len(call.ID) + len(call.Type) + len(call.Function.Name) + len(call.Function.Arguments); w.writtenBytes > writtenBytes {
		return answered{}, errCalls
	}
	if t, ok := w.session.Find(call.Function.Name); ok {
		fields, err := w.callServer(ctx, t, call.Function.Arguments)
		return answered{fields: fields}, err
	}
	// Never run a tool that this run does not have.
	t, ok := w.tool(call.Function.Name)
	if !ok {
		if topic, ok := tools.TopicOf(call.Function.Name); ok && !slices.Contains(w.topics, topic.Name) {
			return answered{}, problem("guide_first", "Load the topic "+topic.Name+" with guide first. This tool comes with it.")
		}
		if server, _, ok := strings.Cut(call.Function.Name, "__"); ok {
			return answered{}, problem("not_mentioned", "This message has no such tool. A server can be used only in a message that mentions it. Ask the owner to write @"+server+".")
		}
		return answered{}, problem("unknown_tool", "There is no such tool in this request.")
	}
	args := []byte(call.Function.Arguments)
	var last struct {
		Reply string `json:"finalReply"`
	}
	if ends(t) {
		var err error
		if args, err = tools.Take(args, &last, "finalReply"); err != nil {
			return answered{}, err
		}
	}
	w.report(t.Activity)
	c := &tools.Call{
		Context: ctx, Files: w.staged, Web: w.web,
		Limits: tools.Limits{Hits: 20, Text: 8 << 10, Picture: maxMedia, Document: maxDocument, Brief: true},
		Now:    w.now, Attachments: w.attachments, Author: "ai", Note: w.DocumentID,
		Loaded: append([]string{""}, w.topics...),
	}
	if c.Changes = (recorder{&w.changes, c}); w.target != nil {
		c.Changes = limited{recorder{&w.changes, c}, *w.target}
	}
	fields, err := t.Run(c, args)
	if topic, ok := fields["topic"].(string); ok && t.Name == "guide" {
		w.learn(topic)
	}
	return answered{fields, c.Media, strings.TrimSpace(last.Reply)}, err
}

// addResults runs the calls of an answer and adds both to the conversation. It
// returns the last answer to the owner, once every call worked.
func (w *work) addResults(ctx context.Context, answer completion) (string, error) {
	w.writtenBytes += len(answer.Content)
	w.toolHistory = append(w.toolHistory, message{Role: "assistant", Content: answer.Content, ToolCalls: answer.ToolCalls, reasoning: answer.reasoning})
	// Not part of the budget for results: the model did not ask for it, and the
	// provider can refuse an answer without it.
	if w.reasoningBytes += answer.reasoning.size(); w.reasoningBytes > reasoningBytes {
		return "", errCalls
	}
	var media []tools.Media
	reply, failed := "", false
	for _, call := range answer.ToolCalls {
		result, err := w.use(ctx, call)
		if problem, ok := tools.AsProblem(err); ok {
			result.fields, failed = problem.Fields(), true
		} else if err != nil {
			return "", fault(ctx, call, err)
		}
		if len(result.media) > 0 && w.unseen != "" {
			result.fields["shown"], result.media = "Not shown, because "+w.unseen, nil
		}
		if w.callsLeft <= 2 {
			// All that the run found out would be lost if it ended without an answer.
			result.fields["lastStep"] = "You can't use tools again for this message. Answer now with what you have, and say what is missing."
		}
		data, err := json.Marshal(result.fields)
		if err != nil {
			return "", fault(ctx, call, err)
		}
		m := message{Role: "tool", ToolCallID: call.ID, Content: string(data)}
		if call.Function.Name == "guide" {
			// From the next message on, the topic is in the instructions.
			m.later = `{"loaded":"It is in your instructions."}`
		} else if _, ok := w.session.Find(call.Function.Name); ok {
			// It has a budget of its own.
		} else if t, _ := w.tool(call.Function.Name); t.Changes {
			// The model has to know what became of a change, however much it read.
			if w.writtenBytes += len(data); w.writtenBytes > writtenBytes {
				return "", errCalls
			}
		} else if left := w.readable(w.resultBytes+len(data)) - w.resultBytes; len(data) <= left {
			w.resultBytes += len(data)
		} else if w.target != nil {
			// Nobody would notice that a page was written from half of the notes.
			return "", errCalls
		} else {
			if data, err = json.Marshal(tooMuch(left)); err != nil {
				return "", fault(ctx, call, err)
			}
			m.Content, result.media, failed = string(data), nil, true
		}
		w.toolHistory = append(w.toolHistory, m)
		media = append(media, result.media...)
		if result.reply != "" {
			reply = result.reply
		}
	}
	if failed || reply == "" {
		w.show(media)
		return "", nil
	}
	return summary(reply), nil
}

// readable is how much the model may read in this run, in bytes. It asks for the
// window of the model only when a run gets long.
func (w *work) readable(wanted int) int {
	if wanted <= leastRead || w.mostRead == nil {
		return leastRead
	}
	return w.mostRead()
}

// mostRead is what fits beside a conversation of this size, up to the limit of
// the owner.
func (s *Service) mostRead(ctx context.Context, model string, conversation int) int {
	if s.maxRead <= leastRead {
		return s.maxRead
	}
	free := (room(s.window(ctx, model)) - conversation) * tokenBytes
	return min(s.maxRead, max(leastRead, free))
}

// tooMuch stands for a result that is longer than what the model may still read.
func tooMuch(left int) tools.Fields {
	return tools.Fields{
		"code": "budget", "bytesLeft": left,
		"message": "Not shown: this is more than you can still read for this message. If a small part is enough, find it with search_note or read only that. Otherwise answer with what you have, and say what you did not read. After the owner's next message you can read more.",
	}
}

// fault is an error of a tool as the owner sees it.
func fault(ctx context.Context, call toolCall, err error) error {
	if ctx.Err() != nil || err == errCalls {
		return err
	}
	log.Printf("ai %s: %v", call.Function.Name, err)
	return errVault
}

// A long summary is no reason to lose the changes it describes.
func summary(reply string) string {
	if len(reply) <= summaryBytes {
		return reply
	}
	return offset.Left(reply, summaryBytes-len("…")) + "…"
}
