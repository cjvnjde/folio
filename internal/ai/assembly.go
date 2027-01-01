package ai

import (
	"cmp"
	"strings"
)

// An assembly puts an answer together from its chunks.
type assembly struct {
	remaining int // bytes left of the output budget
	to        listener
	said      func()
	finished  bool
	cut       bool
	text      strings.Builder
	reasoning reasoning
	calls     []*pendingCall
	latest    map[int]*pendingCall // by the index of its fragments
	used      used
	bare      bool // the provider counted tokens, but wrote nothing
}

type pendingCall struct {
	toolCall
	arguments strings.Builder // parallel calls can arrive interleaved
}

// take adds a part of the answer. finish is why the answer ends with it, in the words of OpenAI,
// or "" when more follows.
func (a *assembly) take(part completion, finish string) error {
	if !part.empty() {
		a.said()
	}
	a.reasoning.add(part.reasoning)
	for i, call := range part.ToolCalls {
		if call.Index != nil {
			i = *call.Index
		}
		if err := a.addCall(i, call); err != nil {
			return err
		}
	}
	if a.remaining -= len(part.Content); a.remaining < 0 {
		return errBudget
	}
	if part.Content != "" {
		a.text.WriteString(part.Content)
		if a.to.text != nil && len(a.calls) == 0 {
			a.to.text(part.Content)
		}
	}
	switch finish {
	case "":
	case "stop":
		a.finished = true
	case "tool_calls":
		if len(a.calls) == 0 {
			return errIncomplete
		}
		a.finished = true
	case "length":
		a.finished, a.cut = true, true
	case "error":
		return errProvider
	case "content_filter":
		return errBlocked
	default:
		return errIncomplete
	}
	return nil
}

func (a *assembly) addCall(index int, part toolCall) error {
	// Models read a dozen notes in one step. The budgets of the run limit what the
	// calls and their results cost, so this only stops an answer that is broken.
	const maxCalls = 64
	if part.Type != "" && part.Type != "function" || len(part.ID) > 256 || len(part.Function.Name) > 64 {
		return errIncomplete
	}
	if a.remaining -= len(part.ID) + len(part.Type) + len(part.Function.Name) + len(part.Function.Arguments); a.remaining < 0 {
		return errBudget
	}
	call := a.latest[index]
	// Some providers give all parallel calls the same index.
	if call == nil || part.ID != "" && call.ID != "" && part.ID != call.ID {
		if len(a.calls) == maxCalls {
			return errIncomplete
		}
		call = &pendingCall{}
		if a.latest == nil {
			a.latest = make(map[int]*pendingCall)
		}
		a.latest[index] = call
		if a.calls = append(a.calls, call); len(a.calls) == 1 && a.to.calling != nil {
			a.to.calling()
		}
	}
	// Some providers repeat these with every fragment of the arguments.
	call.ID = cmp.Or(part.ID, call.ID)
	call.Function.Name = cmp.Or(part.Function.Name, call.Function.Name)
	call.arguments.WriteString(part.Function.Arguments)
	if part.Extra != nil {
		call.Extra = part.Extra
	}
	return nil
}

// completion checks that the answer is whole. The end of the stream alone does
// not say so.
func (a *assembly) completion() (completion, error) {
	out := completion{Content: a.text.String(), reasoning: a.reasoning, Used: a.used}
	if a.finished && a.cut {
		// Only the last call has no end, but the model can have meant them together.
		switch {
		case len(a.calls) > 0:
			out.Cut = cutCall
		case strings.TrimSpace(out.Content) != "":
			out.Cut = cutText
		default:
			out.Cut = cutThought
		}
		return out, nil
	}
	if !a.finished || len(a.calls) == 0 && strings.TrimSpace(out.Content) == "" {
		return completion{}, errIncomplete
	}
	ids := make(map[string]bool)
	for _, call := range a.calls {
		if call.ID == "" || call.Function.Name == "" || ids[call.ID] {
			return completion{}, errIncomplete
		}
		ids[call.ID] = true
		call.Type = "function"
		// Some providers send nothing for a call without arguments.
		call.Function.Arguments = cmp.Or(call.arguments.String(), "{}")
		out.ToolCalls = append(out.ToolCalls, call.toolCall)
	}
	return out, nil
}
