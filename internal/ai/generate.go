package ai

import (
	"context"
	"encoding/json/v2"
	"errors"
	"strings"
	"sync"
)

// generate runs a prepared request to its last event.
func (s *Service) generate(ctx context.Context, w *work, send func(RunEvent)) (RunEvent, error) {
	w.send = send
	w.connect(ctx)
	defer func() { w.session.Close() }() // It can open later.
	notice := strings.Join(w.in.Omissions, " ")
	if notice != "" {
		w.report(notice)
	}
	reply, err := s.converse(ctx, w, func(delta string) { send(RunEvent{Delta: delta}) })
	if err != nil {
		return RunEvent{}, err
	}
	final := RunEvent{Reply: reply, Activity: w.activity}
	final.Edits, final.Actions = w.proposal()
	final.Tasks = w.prepared()
	final.Remembered = w.kept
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
	query := completionRequest{Model: w.Model, ReasoningEffort: w.ReasoningEffort}
	if w.target != nil {
		w.taskReads = s.mostRead(ctx, w.Model, 0)
	}
	system := message{Role: "system", Content: w.instructions()}
	media := mediaBytes
	// More than one when the owner added to the message after an answer.
	var answers []string
	for first := true; ; first = false {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		// Every call sends all of them again.
		if media < w.mediaBytes {
			w.unsee("you looked at as many pictures and files as one message allows. Go on with what you know.")
		}
		if media -= w.mediaBytes; media < 0 {
			return "", errCalls
		}
		if err := w.hear(); err != nil {
			return "", err
		}
		prompt, err := w.prompt()
		if err != nil {
			return "", err
		}
		// A topic of the guide can bring tools along.
		if query.Tools, err = w.toolSpecs(); err != nil {
			return "", err
		}
		query.Messages = w.conversation(system, prompt)
		if first {
			if err := s.fit(ctx, w, query); err != nil {
				return "", err
			}
			query.Messages = w.conversation(system, prompt)
			size := tokens(query.Messages...)
			w.mostRead = sync.OnceValue(func() int { return s.mostRead(ctx, w.Model, size) })
		}
		answer, before := w.journal.next()
		if !before {
			answer, err = s.provider.complete(ctx, query, stream)
		}
		if errors.Is(err, errTooLong) && compactable(w.earlier) {
			// The provider knows best how much fits.
			if err := s.shrink(ctx, w, tokens(query.Messages...)/2); err != nil {
				return "", err
			}
			continue
		}
		if err != nil && w.refusedPictures(err) {
			continue
		}
		if err != nil {
			return "", err
		}
		reply := answer.Content
		if len(answer.ToolCalls) > 0 {
			if reply, err = w.addResults(ctx, answer); err != nil {
				return "", err
			}
		}
		if reply != "" || len(answer.ToolCalls) == 0 {
			answers = append(answers, reply)
			if w.finished() {
				return strings.Join(answers, between), nil
			}
			if err := w.goOn(answer, reply); err != nil {
				return "", err
			}
			stream(between)
		}
		if w.callsLeft--; w.callsLeft <= 0 {
			return "", errCalls
		}
	}
}

// conversation is all that the model gets with the next call.
func (w *work) conversation(system, prompt message) []message {
	messages := []message{system}
	for _, t := range w.earlier {
		messages = append(messages, t.messages()...)
	}
	return append(append(messages, prompt), w.toolHistory...)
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
