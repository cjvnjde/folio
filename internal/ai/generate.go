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
	reply, err := s.converse(ctx, w, func(delta string) { send(RunEvent{Delta: delta}) })
	if err != nil {
		return RunEvent{}, err
	}
	final := RunEvent{Reply: reply}
	final.Edits, final.Actions = w.proposal()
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

// converse asks the model and runs the tools it calls, until it answers. The
// answer can come along with its last change.
func (s *Service) converse(ctx context.Context, w *work, stream func(string)) (string, error) {
	specs, err := w.toolSpecs()
	if err != nil {
		return "", err
	}
	query := completionRequest{Model: w.Model, ReasoningEffort: w.ReasoningEffort, Tools: specs}
	system := message{Role: "system", Content: w.instructions()}
	media := mediaBytes
	for {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		// Every call sends all of them again.
		if media -= w.mediaBytes; media < 0 {
			return "", errCalls
		}
		prompt, err := w.prompt()
		if err != nil {
			return "", err
		}
		query.Messages = append([]message{system, prompt}, w.toolHistory...)
		answer, err := s.provider.complete(ctx, query, stream)
		if err != nil && w.refusedPictures(err) {
			continue
		}
		if err != nil || len(answer.ToolCalls) == 0 {
			return answer.Content, err
		}
		if reply, err := w.addResults(ctx, answer); err != nil || reply != "" {
			return reply, err
		}
		if w.callsLeft--; w.callsLeft == 0 {
			return "", errCalls
		}
	}
}

// prompt is the owner's message.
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
