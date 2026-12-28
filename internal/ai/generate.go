package ai

import (
	"cmp"
	"context"
	"encoding/json/v2"
	"errors"
	"strings"
	"sync"

	"folio/internal/links"
	"folio/internal/tools"
)

// generate runs a prepared request to its last event.
func (s *Service) generate(ctx context.Context, w *work, send func(RunEvent)) (RunEvent, error) {
	w.send = send
	w.help = func(ctx context.Context, role ModelRole, t task, calls int) helped {
		return s.help(ctx, w, role, t, calls)
	}
	w.find = func(ctx context.Context, in tools.WebSearch) ([]tools.WebResult, spending, error) {
		return s.search(ctx, w, in)
	}
	w.lookBack = func(ctx context.Context, query, chat string, from int) (tools.Fields, error) {
		return s.recalled(ctx, w, query, chat, from)
	}
	w.prove = func(ctx context.Context, note string, cited []links.Citation) []Source {
		return s.prove(ctx, w, note, cited)
	}
	w.desk = new(sync.Mutex)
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
	w.answered = true
	w.answeredPlan()
	w.dropUnproven(ctx)
	w.compare()
	final := RunEvent{Reply: w.withCopy(reply), Activity: w.activity}
	final.Edits, final.Actions = w.proposal()
	final.Tasks = w.prepared()
	final.Remembered = w.kept
	final.Cost = s.bill(ctx, w.spent)
	if w.inChat() && w.target == nil {
		final.Sources = s.prove(ctx, w, w.DocumentID, links.Citations(reply))
	}
	if notice != "" {
		final.Reply += "\n\nContext: " + notice
	}
	return final, nil
}

// report tells the owner what the run is doing.
func (w *work) report(activity string) {
	if w.send != nil {
		w.send(RunEvent{Progress: activity, Answered: w.answered})
	}
}

// converse asks the model and runs the tools it calls, until it answers. The
// answer can come along with its last change.
func (s *Service) converse(ctx context.Context, w *work, stream func(string)) (string, error) {
	query := completionRequest{Model: w.Model, ReasoningEffort: w.ReasoningEffort, chat: cmp.Or(w.ConversationID, w.ThreadID, w.ID)}
	// More than one when the owner added to the message after an answer.
	var answers []string
	for first := true; ; first = false {
		if err := ctx.Err(); err != nil {
			return "", err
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
		// Not every model stops when it is told that this is the last step.
		if query.Choice = ""; w.callsLeft <= 1 && len(query.Tools) > 0 {
			query.Choice = "none"
		}
		query.Messages = w.conversation(prompt)
		if first {
			if err := s.fit(ctx, w, query); err != nil {
				return "", err
			}
			query.Messages = w.conversation(prompt)
		}
		w.fewerPictures()
		s.makeRoom(ctx, w, query)
		query.Messages = w.conversation(prompt)
		answer, before := w.journal.next()
		if !before {
			answer, err = s.complete(ctx, query, stream, func() { w.report("The AI provider has a problem. Trying again…") })
		}
		if errors.Is(err, errTooLong) {
			// The provider knows best how much fits.
			if size := w.sizeOf(query); w.clear(size/2, 1) {
				w.journal.undo()
				continue
			} else if compactable(w.earlier) {
				w.journal.undo()
				if err := s.shrink(ctx, w, query, size/2); err != nil {
					return "", err
				}
				continue
			}
		}
		if err != nil && w.refusedPictures(err) {
			w.journal.undo()
			continue
		}
		if err != nil {
			return "", err
		}
		w.measure(query, answer.Used)
		w.spend(w.spends(), w.Model, answer.Used)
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
		// What a run did before it had to go on again is no reason to end it.
		if !before {
			w.callsLeft--
		}
		if w.callsLeft <= 0 {
			return "", errCalls
		}
	}
}

// conversation is all that the model gets with the next call.
func (w *work) conversation(prompt message) []message {
	return append(append(w.before(w.earlier), prompt), w.toolHistory...)
}

// before is what comes before a message that follows these turns.
func (w *work) before(turns []turn) []message {
	messages := []message{{Role: "system", Content: w.instructions()}}
	for _, t := range turns {
		messages = append(messages, t.messages()...)
	}
	return messages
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
