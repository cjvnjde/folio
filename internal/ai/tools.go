package ai

import (
	"encoding/json/v2"
	"errors"
)

func activity(tool string) string {
	switch tool {
	case "search_vault":
		return "Searching notes…"
	case "read_note":
		return "Reading a note…"
	case "list_tags":
		return "Reading tags…"
	case "list_templates", "fill_template":
		return "Reading templates…"
	case "web_search":
		return "Searching the web…"
	case "open_url":
		return "Reading a web page…"
	case "read_attachment":
		return "Reading an attachment…"
	case "list_comments", "read_comment":
		return "Reading comments…"
	default:
		return "Checking the current page…"
	}
}

var (
	errTool  = errors.New("The AI requested an unavailable tool. Nothing was applied.")
	errCalls = errors.New("This request exceeds the AI call or context budget. Select a smaller passage or use fewer attachments or comments.")
)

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

func (w *work) lookup(call toolCall) (any, error) {
	w.lookups++
	if w.lookups > 64 {
		return nil, errCalls
	}
	if w.progress != nil {
		w.progress(activity(call.Function.Name))
	}
	switch call.Function.Name {
	case "search_vault", "read_note":
		return w.vaultResult(call)
	case "list_tags", "list_templates", "fill_template":
		return w.markupResult(call)
	case "web_search", "open_url":
		return w.web.result(w.ctx, call)
	case "read_attachment":
		return w.readAttachment(call)
	case "apply_edits":
		return nil, mistake("Call apply_edits alone, after everything you need is read.")
	case "update_vault":
		if w.ThreadID == "" {
			return nil, mistake("Call update_vault alone, after everything you need is read.")
		}
	case "search_page", "read_page":
		if w.in.Lines == 0 {
			return nil, errTool
		}
		w.snapshotCalls++
		if w.snapshotCalls > 32 {
			return nil, errCalls
		}
		if call.Function.Name == "search_page" {
			return w.searchPage(call.Function.Arguments)
		}
		return w.readPage(call.Function.Arguments)
	case "list_comments", "read_comment":
		if w.ThreadID == "" {
			return w.commentResult(call)
		}
	}
	return nil, errTool
}

func (w *work) addResults(answer completion) error {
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
		result, err := w.lookup(call)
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
	return nil
}
