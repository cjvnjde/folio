package ai

import (
	"context"
	"encoding/json/v2"
	"strings"
)

// generate runs a prepared request to its last event.
func (s *Service) generate(ctx context.Context, w *work, send func(RunEvent)) (RunEvent, error) {
	w.send = send
	notice := strings.Join(w.in.Omissions, " ")
	if notice != "" {
		w.report(notice)
	}
	answer, err := s.converse(ctx, w, func(delta string) { send(RunEvent{Delta: delta}) })
	if err != nil {
		return RunEvent{}, err
	}
	final := RunEvent{Reply: answer.Content}
	if t, args := w.proposal(answer); t.propose != nil {
		w.report(t.activity)
		if final, err = t.propose(w, args); err != nil {
			return RunEvent{}, err
		}
	}
	final.Actions = append(w.canvasActions(), final.Actions...)
	if notice != "" {
		final.Reply += "\n\nContext: " + notice
	}
	return final, nil
}

// report tells the owner what the run is doing.
func (w *work) report(activity string) {
	if w.send != nil {
		w.send(RunEvent{Progress: activity})
	}
}

// proposal returns the tool that ends the run, if the answer calls it alone.
func (w *work) proposal(answer completion) (tool, string) {
	if len(answer.ToolCalls) != 1 {
		return tool{}, ""
	}
	t, err := w.tool(answer.ToolCalls[0])
	if err != nil || t.propose == nil {
		return tool{}, ""
	}
	return t, answer.ToolCalls[0].Function.Arguments
}

// converse asks the model and runs the tools it calls until it answers or
// proposes changes.
func (s *Service) converse(ctx context.Context, w *work, stream func(string)) (completion, error) {
	query := completionRequest{Model: w.Model, ReasoningEffort: w.ReasoningEffort, Tools: w.toolSpecs()}
	system := message{Role: "system", Content: w.instructions()}
	media := 16 << 20 // bytes of pictures and PDFs left to send
	for {
		if err := ctx.Err(); err != nil {
			return completion{}, err
		}
		// Every call sends all of them again.
		if media -= w.mediaBytes; media < 0 {
			return completion{}, errCalls
		}
		prompt, err := w.prompt()
		if err != nil {
			return completion{}, err
		}
		query.Messages = append([]message{system, prompt}, w.toolHistory...)
		answer, err := s.provider.complete(ctx, query, stream)
		if err != nil && w.refusedPictures(err) {
			continue
		}
		if err != nil || len(answer.ToolCalls) == 0 {
			return answer, err
		}
		if t, _ := w.proposal(answer); t.propose != nil {
			return answer, nil
		}
		if w.callsLeft--; w.callsLeft == 0 {
			return completion{}, errCalls
		}
		if err := w.addResults(ctx, answer); err != nil {
			return completion{}, err
		}
	}
}

// prompt is the owner's message. A tool that reads an attachment adds to it.
func (w *work) prompt() (message, error) {
	text, err := json.Marshal(w.in)
	if err != nil {
		return message{}, errProvider
	}
	if len(w.media) == 0 {
		return message{Role: "user", Content: string(text)}, nil
	}
	return message{Role: "user", Content: append([]contentPart{textPart(string(text))}, w.media...)}, nil
}
