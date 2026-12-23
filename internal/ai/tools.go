package ai

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
)

// A tool is something the model may call during a run. To add one, define it
// beside the data it reads and list it in tools.
type tool struct {
	toolSpec
	// activity is what the owner sees while the tool runs.
	activity string
	// offered tells whether a run has this tool. Without it every run does.
	offered func(*work) bool
	// A tool either looks something up for the model, or ends the run with the
	// changes it proposes. Exactly one of these is set. Both get the arguments
	// as the model wrote them.
	lookup  func(*work, context.Context, string) (any, error)
	propose func(*work, string) (RunEvent, error)
}

// tools are all tools of a run, in the order the model sees them.
var tools = []tool{
	applyEdits, searchVault, readNote, listTags, listTemplates, fillTemplate, readAttachment, openURL, webSearch,
	searchPage, readPage, listComments, readComment, readCanvas, editCanvas, updateVault,
}

func (w *work) offers(t tool) bool { return t.offered == nil || t.offered(w) }

// A reply in a comment thread is about its passage alone.
func inChat(w *work) bool { return w.ThreadID == "" }

func (w *work) toolSpecs() []toolSpec {
	var list []toolSpec
	for _, t := range tools {
		if w.offers(t) {
			list = append(list, t.toolSpec)
		}
	}
	return list
}

var (
	errTool  = errors.New("The AI requested an unavailable tool. Nothing was applied.")
	errCalls = errors.New("This request exceeds the AI call or context budget. Select a smaller passage or use fewer attachments or comments.")
)

// tool finds the tool that a call names. Never run one that was not offered.
func (w *work) tool(call toolCall) (tool, error) {
	for _, t := range tools {
		if t.Name == call.Function.Name && w.offers(t) {
			return t, nil
		}
	}
	return tool{}, errTool
}

// A mistake is something the model can correct, such as a bad argument or a
// path that does not exist. It gets the text as the result of its call, and the
// budgets of the run bound how often it tries again. Any other error of a call
// ends the run.
type mistake string

func (m mistake) Error() string { return string(m) }

// arguments decodes what the model sent to a tool.
func arguments(raw string, into any) error {
	if err := json.Unmarshal([]byte(raw), into, json.RejectUnknownMembers(true)); err != nil {
		return mistake("Invalid arguments. " + err.Error())
	}
	return nil
}

// offsetParameters are for a tool that returns a list in pages.
var offsetParameters = jsontext.Value(`{"type":"object","additionalProperties":false,"properties":{"offset":{"type":"integer","minimum":0}}}`)

// lookup runs one call of a tool that reads.
func (w *work) lookup(ctx context.Context, call toolCall) (any, error) {
	if w.lookups++; w.lookups > 64 {
		return nil, errCalls
	}
	t, err := w.tool(call)
	if err != nil {
		return nil, err
	}
	if t.lookup == nil {
		return nil, mistake("Call " + t.Name + " alone, after everything you need is read.")
	}
	w.report(t.activity)
	return t.lookup(w, ctx, call.Function.Arguments)
}

// addResults runs the calls of an answer and adds both to the conversation.
func (w *work) addResults(ctx context.Context, answer completion) error {
	const budget = 64 << 10
	w.toolBytes += len(answer.Content)
	w.toolHistory = append(w.toolHistory, message{Role: "assistant", Content: answer.Content, ToolCalls: answer.ToolCalls, reasoning: answer.reasoning})
	// Not part of the budget for results: the model did not ask for it, and the
	// provider can refuse an answer without it.
	if w.reasoningBytes += answer.reasoning.size(); w.reasoningBytes > 1<<20 {
		return errCalls
	}
	for _, call := range answer.ToolCalls {
		w.toolBytes += len(call.ID) + len(call.Type) + len(call.Function.Name) + len(call.Function.Arguments)
		if w.toolBytes > budget {
			return errCalls
		}
		result, err := w.lookup(ctx, call)
		if problem, ok := errors.AsType[mistake](err); ok {
			result = map[string]string{"error": string(problem)}
		} else if err != nil {
			return err
		}
		data, err := json.Marshal(result)
		if err != nil {
			return errTool
		}
		w.toolBytes += len(data)
		if w.toolBytes > budget {
			return errCalls
		}
		w.toolHistory = append(w.toolHistory, message{Role: "tool", ToolCallID: call.ID, Content: string(data)})
	}
	w.showCanvases()
	return nil
}
