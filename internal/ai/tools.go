package ai

import (
	"context"
	"encoding/json/v2"
	"errors"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/google/jsonschema-go/jsonschema"

	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

// The assistant has the shared tools of internal/tools, and Own on top of them.
// Add a tool there, not here, unless an MCP client can't have it: contributing/tools.md.

// Own are the tools that only the assistant has.
var Own = []tools.Tool{controlApp, rememberTool, readMemory, openServer, saveFile, runPython, makePicture, editImage, drawOnImage, searchChats, askHelpers, askAdvanced, screenItems, updatePlan, askOwner, pinFinding}

// The arguments that only the assistant's tools have.
var finalReply = map[string]*jsonschema.Schema{
	"finalReply": {Type: "string", Description: "Only with your last change: your short answer to the owner in Markdown. It ends your turn, so leave it out while something is left to do, or when the owner wants to read more in the chat than what you changed."},
}

// What a run may use, in bytes unless it says otherwise.
const (
	// Far more than an answer needs. They only keep a run that is broken from filling
	// the memory and the database.
	writtenBytes   = 16 << 20 // of what it writes, with the results of its changes
	reasoningBytes = 64 << 20

	summaryBytes = 4096
)

var (
	errCalls = errors.New("The assistant went on for very long without an answer, so Folio stopped it. Ask for a smaller part.")
	errVault = errors.New("The assistant could not read the workspace. Nothing was applied.")
)

// tools are those that this run has now. A tool that belongs to a topic of the
// guide comes with it.
func (w *work) tools() []tools.Tool {
	return slices.DeleteFunc(append(tools.For(w.web), Own...), func(t tools.Tool) bool {
		if w.role != "" {
			return !helperTool(t)
		}
		if topic, ok := tools.TopicOf(t.Name); ok && !slices.Contains(w.topics, topic.Name) {
			return true
		}
		if w.NewPicture != nil {
			return t.Name != makePicture.Name || w.paint == nil
		}
		switch t.Name {
		case askAdvanced.Name:
			// A task runs again and again, and nobody looks at what it costs.
			return !w.advised() || w.target != nil
		case searchChats.Name:
			return w.target != nil
		case updatePlan.Name, askOwner.Name:
			// A comment is short, and has no place for them.
			return !w.inChat() || w.target != nil
		case pinFinding.Name:
			return !w.inChat() || !slices.Contains(w.topics, "research")
		case readMemory.Name:
			return !w.hasDetails()
		case openServer.Name:
			// In a chat it stays when all are open: the cache of the provider starts with
			// the list of tools.
			return len(w.servers) == 0 || w.target != nil && len(w.servers) == len(w.mentioned)
		case saveFile.Name:
			// It stays for the cache too. A scheduled task writes only to its page or folder.
			return (len(w.servers) == 0 && w.sandbox == nil) || w.target != nil
		case runPython.Name:
			return w.sandbox == nil || w.target != nil || w.about != nil
		case screenItems.Name:
			return !w.canScreen || w.about != nil
		}
		if w.target != nil {
			return !taskTool(t)
		}
		switch t.Name {
		case rememberTool.Name:
			return !w.remembering()
		case makePicture.Name:
			// A comment on a picture changes that one with edit_image.
			return w.paint == nil || w.about != nil
		case controlApp.Name:
			return w.about != nil
		case editImage.Name:
			return w.about == nil || w.paint == nil
		case drawOnImage.Name:
			return w.about == nil
		}
		return false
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

// inChat tells whether the run is a turn of the chat. A comment has nearly the same
// tools, but it keeps only its text: no memory, plan, questions or transcript.
func (q RunRequest) inChat() bool { return q.ThreadID == "" && q.NewPicture == nil }

// ends tells whether a tool can take the last answer along. After a drawing the
// model has to look at it first.
func ends(t tools.Tool) bool { return t.Changes && t.Name != "edit_canvas" && t.Name != downloads }

// downloads is the tool that saves a file of the web. That is done at once, and the model
// learns only from the result where the file is.
const downloads = "download"

// savedNow tells whether a call saved a file at once, by its result: every other change
// has no ID before the run is over. It returns the ID.
func savedNow(t tools.Tool, r result) (id string, ok bool) {
	if r.Failed || t.Name != downloads && t.Name != saveFile.Name && t.Name != "duplicate_file" {
		return "", false
	}
	var saved struct {
		ID string `json:"id"`
	}
	err := json.Unmarshal([]byte(r.Content), &saved)
	return saved.ID, err == nil && saved.ID != ""
}

// awayFrom tells whether a call works without the vault, on the web alone.
func awayFrom(t tools.Tool, args []byte) bool {
	var in struct {
		Path string `json:"path"`
	}
	return slices.Contains(t.Needs, tools.Web) || t.Name == "grep" && json.Unmarshal(args, &in) == nil && tools.OnTheWeb(in.Path)
}

func (w *work) toolSpecs() ([]toolSpec, error) {
	var list []toolSpec
	for _, t := range w.tools() {
		schema := t.Schema(nil)
		if ends(t) {
			schema = t.Schema(finalReply)
		}
		parameters, err := json.Marshal(schema, json.Deterministic(true))
		if err != nil {
			return nil, err
		}
		list = append(list, toolSpec{Name: t.Name, Description: t.Description, Parameters: parameters})
	}
	return append(list, w.serverSpecs()...), nil
}

// answered is what came of one call.
type answered struct {
	fields   tools.Fields
	media    []tools.Media
	received []received // from an MCP server
	server   *ServerCall
	reply    string // the last answer to the owner, if the call has one
	err      error  // of a call that ran ahead
	paid     []spending
}

// use runs one call. Its problems are for the model to correct, and any other
// error ends the run.
func (w *work) use(ctx context.Context, at int, call toolCall) (answered, error) {
	if w.writtenBytes += len(call.ID) + len(call.Type) + len(call.Function.Name) + len(call.Function.Arguments); w.writtenBytes > writtenBytes {
		return answered{}, errCalls
	}
	if ran, ok := w.ready[at]; ok {
		out := ran()
		w.paid = append(w.paid, out.paid...)
		if out.server != nil {
			w.calls = append(w.calls, *out.server)
		}
		return out, out.err
	}
	if t, ok := w.session.Find(call.Function.Name); ok {
		return w.callServer(ctx, t, call.Function.Arguments)
	}
	// Never run a tool that this run does not have.
	t, ok := w.tool(call.Function.Name)
	if !ok {
		if topic, ok := tools.TopicOf(call.Function.Name); ok && !slices.Contains(w.topics, topic.Name) {
			return answered{}, problem("guide_first", "Load the topic "+topic.Name+" with guide first. This tool comes with it.")
		}
		if call.Function.Name == pinFinding.Name && w.inChat() && !slices.Contains(w.topics, "research") {
			return answered{}, problem("guide_first", "Load the topic research with guide first. This tool comes with it.")
		}
		if server, _, ok := strings.Cut(call.Function.Name, "__"); ok && len(w.servers) > 0 {
			return answered{}, problem("open_first", "There is no such tool now. Those of a server come with open_server. Is "+server+" one of servers, and open?")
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
	w.report(doing(t, call))
	c, paid := w.callFor(ctx)
	standUp := func() {}
	if !awayFrom(t, args) {
		if t.Changes || slices.Contains(t.Needs, tools.Write) {
			standUp = w.sitDown()
		} else {
			standUp = w.readDesk()
		}
	}
	fields, err := func() (tools.Fields, error) {
		defer standUp() // also after a mistake, or all others would wait for good
		return t.Run(c, args)
	}()
	w.paid = append(w.paid, *paid...)
	w.addHash(t.Name, fields)
	if topic, ok := fields["topic"].(string); ok && t.Name == "guide" {
		w.learn(topic)
	}
	if server, ok := fields["server"].(string); ok && t.Name == openServer.Name {
		fields, err = w.openServer(ctx, server)
	}
	if chat, ok := fields["chat"].(string); ok && t.Name == searchChats.Name {
		fields, err = w.lookBack(ctx, fields["query"].(string), chat, fields["offset"].(int))
	}
	if q, ok := fields["asked"].(OwnerQuestion); ok && err == nil && t.Name == askOwner.Name {
		fields, err = w.put(ctx, q)
	}
	if f, ok := fields["finding"].(findingArgs); ok && err == nil && t.Name == pinFinding.Name {
		fields, err = w.applyFinding(f)
	}
	var got []received
	if py, ok := fields["python"].(pythonArgs); ok && err == nil && t.Name == runPython.Name {
		fields, got, err = w.runPython(ctx, c, py)
	}
	if sc, ok := fields["screen"].(screenItemsArgs); ok && err == nil && t.Name == screenItems.Name {
		fields, err = w.runScreenItems(ctx, c, sc)
	}
	if tasks, ok := fields["tasks"].([]task); ok {
		switch t.Name {
		case askHelpers.Name:
			fields, err = w.sendOut(ctx, ModelRoleCheap, tasks)
		case askAdvanced.Name:
			fields, err = w.sendOut(ctx, ModelRoleAdvanced, tasks)
		}
	}
	return answered{fields: fields, media: c.Media, received: got, reply: strings.TrimSpace(last.Reply)}, err
}

// How much of a note or a text file the model gets at once. Each part is a step of its own,
// so a note that would go along as a whole has to fit: wholeScopeBytes.
const readBytes = 32 << 10

// callFor is what a tool gets to see of the run, and what the tool will have cost.
func (w *work) callFor(ctx context.Context) (*tools.Call, *[]spending) {
	paid := new([]spending)
	c := &tools.Call{
		Context: ctx, Files: w.staged, Web: w.web, PDFs: w.pdfs, Sheets: w.sheets,
		Limits: tools.Limits{Hits: 20, Text: 8 << 10, Read: readBytes, Picture: maxMedia, File: w.uploadLimit, Brief: true},
		Now:    w.now, Since: w.since, Attachments: w.attachments, Author: "ai", Note: w.noteID(), Home: w.folder.Path,
		Loaded: append([]string{""}, w.topics...),
	}
	c.Search = func(ctx context.Context, in tools.WebSearch) ([]tools.WebResult, error) {
		results, cost, err := w.find(ctx, in)
		if err == nil {
			*paid = append(*paid, cost)
		}
		return results, err
	}
	if w.role != "" {
		c.Limits.Text, c.Limits.Read, c.Limits.Page = helperPart, helperPart, helperPart
	}
	if c.Changes = (recorder{&w.changes, c}); w.target != nil {
		c.Changes = limited{recorder{&w.changes, c}, *w.target}
	}
	return c, paid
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
	if err := w.journal.answered(answer); err != nil {
		return "", err
	}
	w.ready = nil
	var finishBatch func()
	defer func() {
		if finishBatch != nil {
			finishBatch()
		}
	}()
	var media []tools.Media
	reply, failed := "", false
	for i, call := range answer.ToolCalls {
		r, ok := w.journal.known(i)
		if ok && r.Content == "" && len(r.Helped) > 0 {
			// Folio stopped while helpers were out. Only those that were not back go again.
			w.helped, ok = r.Helped, false
		}
		if ok && !r.Asked.IsZero() {
			// Or while it waited for the owner.
			w.asked, ok = r.Asked, false
		}
		var err error
		if ok {
			r, err = w.repeat(ctx, call, r)
		} else {
			if w.ready[i] == nil {
				if finishBatch != nil {
					finishBatch()
					finishBatch = nil
				}
				finishBatch = w.startBatch(ctx, answer.ToolCalls, i)
			}
			r, err = w.resultOf(ctx, i, call)
		}
		if err != nil {
			return "", err
		}
		if goesOn := true; !ok {
			if r, goesOn = w.goesOn(call, r); !goesOn {
				w.callsLeft = min(w.callsLeft, 2)
			}
			if w.callsLeft <= 2 {
				r = lastStep(r)
			} else {
				r = w.goesWith(answer.ToolCalls, w.askForWords(ctx, call, w.askAbout(call, r)))
			}
		} else if _, goesOn = w.goesOn(call, r); !goesOn {
			w.callsLeft = min(w.callsLeft, 2)
		}
		w.spent = append(w.spent, r.Spent...)
		for _, h := range r.Helped {
			w.spent = append(w.spent, h.Spent...)
		}
		if left := w.recordHelped(r.Helped); len(left) > 0 && !ok {
			r.Content = withField(r.Content, "notPinned", left)
		}
		w.saw(r.Content)
		w.journal.done(i, r)
		w.did(call, r)
		pinned := call.Function.Name == pinFinding.Name || hasStructuredHelped(r.Helped)
		w.toolHistory = append(w.toolHistory, message{Role: "tool", ToolCallID: call.ID, Content: r.Content, later: r.Later, dear: len(r.Helped) > 0 || call.Function.Name == askOwner.Name, pinned: pinned})
		media = append(media, r.Media...)
		media = append(media, w.receive(r.Received)...)
		failed = failed || r.Failed
		if r.Reply != "" {
			reply = r.Reply
		}
		saves := slices.Contains([]string{makePicture.Name, editImage.Name, saveFile.Name, runPython.Name, downloads, "duplicate_file"}, call.Function.Name)
		if !ok && (r.Server != nil || len(r.Spent) > 0 || saves || call.Function.Name == askOwner.Name) {
			// What another server did must not be done twice, nor paid for twice, a file must
			// not be saved twice, and the owner must not be asked twice.
			if err := w.journal.write(); err != nil {
				return "", err
			}
		}
	}
	if err := w.journal.write(); err != nil {
		return "", err
	}
	if failed || reply == "" {
		w.show(media)
		return "", nil
	}
	return summary(reply), nil
}

// resultOf runs a call and gives what the model gets for it.
func (w *work) resultOf(ctx context.Context, at int, call toolCall) (result, error) {
	var r result
	_, elsewhere := w.session.Find(call.Function.Name)
	calls := len(w.calls)
	w.sending = func() error {
		// From here on it can have been done.
		w.journal.done(at, result{Server: &ServerCall{}})
		return w.journal.write()
	}
	w.back = func(all []helped) error {
		w.journal.done(at, result{Helped: all})
		return w.journal.write()
	}
	w.pausing = func(since time.Time) error {
		w.journal.done(at, result{Asked: since})
		return w.journal.write()
	}
	answer, err := w.use(ctx, at, call)
	r.Spent, w.paid = w.paid, nil
	r.Waited, w.waited = w.waited, 0
	r.Helped, w.helped = w.helped, nil
	if problem, ok := tools.AsProblem(err); ok {
		answer.fields, r.Failed = problem.Fields(), true
	} else if err != nil {
		return r, fault(ctx, call, err)
	}
	if len(answer.media) > 0 && w.unseen != "" {
		answer.fields["shown"], answer.media = "Not shown, because "+w.unseen, nil
	}
	// In a fixed order, so that circle sees when a result is the same again.
	data, err := json.Marshal(answer.fields, json.Deterministic(true))
	if err != nil {
		return r, fault(ctx, call, err)
	}
	r.Content, r.Media, r.Received, r.Reply = string(data), answer.media, answer.received, answer.reply
	if elsewhere {
		if r.Server = new(ServerCall); len(w.calls) > calls {
			*r.Server = w.calls[calls]
		}
		return r, nil
	}
	if call.Function.Name == "guide" {
		// From the next message on, the topic is in the instructions.
		r.Later = `{"loaded":"It is in your instructions."}`
		return r, nil
	}
	if call.Function.Name == openServer.Name && !r.Failed {
		r.Later = `{"closed":"It was open for that message only."}`
	}
	return w.count(call, r)
}

// count notes how much a change wrote.
func (w *work) count(call toolCall, r result) (result, error) {
	if t, _ := w.tool(call.Function.Name); t.Changes {
		if w.writtenBytes += len(r.Content); w.writtenBytes > writtenBytes {
			return r, errCalls
		}
	}
	return r, nil
}

// repeat brings the run to where it was after a call, before the server started
// again. The model gets the same result as then. Only a change is made again,
// because the staged vault has to have it, and so is the guide.
func (w *work) repeat(ctx context.Context, call toolCall, r result) (result, error) {
	if r.Server != nil {
		if r.Content == "" {
			r = unknownCall(call)
		}
		if r.Server.Tool != "" {
			w.calls = append(w.calls, *r.Server)
		}
		return r, nil
	}
	t, _ := w.tool(call.Function.Name)
	if r.Failed && (t.Name == editImage.Name || t.Name == "edit_canvas") {
		// These depend on more than the vault. They could work this time.
		return r, nil
	}
	if _, saved := savedNow(t, r); t.Changes && t.Name != downloads && !saved || t.Name == "guide" {
		if w.journal != nil {
			w.journal.earlier = r.Canvases
		}
		if t.Name == editImage.Name && !r.Failed {
			var made vault.Entry
			_ = json.Unmarshal([]byte(r.Content), &made)
			w.painting = made.ID
		}
		_, err := w.use(ctx, -1, call)
		w.painting = ""
		if _, isProblem := tools.AsProblem(err); err != nil && !isProblem {
			return r, fault(ctx, call, err)
		}
		if (err != nil) != r.Failed {
			return r, errChanged
		}
		if t.Name == "guide" {
			return r, nil
		}
		w.writtenBytes += len(r.Content)
		return r, nil
	}
	switch t.Name {
	case makePicture.Name:
		w.painted++
	case pinFinding.Name:
		if !r.Failed {
			w.replayFinding(call.Function.Arguments)
		}
	case openServer.Name:
		var was struct {
			Server string `json:"server"`
		}
		if json.Unmarshal([]byte(r.Content), &was) == nil && was.Server != "" {
			// It can be gone by now. Then its tools say so.
			if _, err := w.openServer(ctx, was.Server); ctx.Err() != nil {
				return r, err
			}
		}
	}
	w.report(doing(t, call))
	w.writtenBytes += len(call.ID) + len(call.Type) + len(call.Function.Name) + len(call.Function.Arguments)
	return r, nil
}

// unknownCall is the result of a call to an MCP server that was under way when
// Folio stopped.
func unknownCall(call toolCall) result {
	server, tool, _ := strings.Cut(call.Function.Name, "__")
	data, _ := json.Marshal(problem("no_answer", "Folio stopped during this call. It can have been done all the same, so don't repeat one that changes something.").(*tools.Problem).Fields())
	return result{
		Content: string(data), Failed: true,
		Server: &ServerCall{Server: server, Tool: tool, Arguments: shorten(call.Function.Arguments, shownCallBytes), Status: CallStatusUnknown},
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
