package ai

import (
	"cmp"
	"context"
	"encoding/json/v2"
	"errors"
	"slices"
	"strings"
	"sync"

	"folio/internal/links"
	"folio/internal/tools"
)

// generate runs a prepared request to its last event.
func (s *Service) generate(ctx context.Context, w *work, send func(RunEvent)) (RunEvent, error) {
	w.send = send
	for i := range w.activity {
		if w.activity[i].Kind == ActivityKindSkill {
			send(RunEvent{Did: &w.activity[i]})
		}
	}
	w.help = func(ctx context.Context, role ModelRole, t task, calls int) helped {
		return s.help(ctx, w, role, t, calls)
	}
	w.find = func(ctx context.Context, in tools.WebSearch) ([]tools.WebResult, spending, error) {
		return s.search(ctx, w, in)
	}
	w.lookBack = func(ctx context.Context, query, chat string, from int) (tools.Fields, error) {
		return s.recalled(ctx, w, query, chat, from)
	}
	w.findChat = s.findChat
	w.prove = func(ctx context.Context, note string, cited []links.Citation) []Source {
		return s.prove(ctx, w, note, cited)
	}
	w.decide = s.decide
	w.desk = new(sync.RWMutex)
	w.connect(ctx)
	defer func() { w.session.Close() }() // It can open later.
	if len(w.attempt.messages) > 0 {
		one := Activity{Kind: ActivityKindRead, Text: "Took up the answer that failed"}
		if w.attempt.stopped {
			one.Text = "Took up the answer that was stopped"
		}
		w.tell(one)
	}
	// That something is in an earlier message matters only to the model.
	notice := strings.Join(slices.DeleteFunc(slices.Clone(w.in.Omissions), func(note string) bool { return strings.HasSuffix(note, isRepeated) }), " ")
	if notice != "" {
		w.report(notice)
	}
	reply, err := s.converse(ctx, w, func(delta string) { send(RunEvent{Delta: delta}) })
	if err != nil {
		return RunEvent{}, err
	}
	reply = links.PlainTitles(reply)
	w.answered = true
	w.answeredPlan()
	w.dropUnproven(ctx)
	w.compare()
	final := RunEvent{Reply: w.withPictures(w.withCopy(reply)), Activity: w.activity}
	final.Edits, final.Actions = w.proposal()
	final.UI = w.uiActions()
	final.Tasks = w.prepared()
	final.Remembered = w.kept
	if w.inChat() && w.target == nil {
		final.Sources = s.proveReply(ctx, w, w.noteID(), reply, links.Citations(reply))
		final.ContextUsed, final.ContextLimit = s.contextUsage(ctx, w)
	}
	final.Cost = s.bill(ctx, w.spent)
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
	query := completionRequest{Model: w.Model, ReasoningEffort: w.ReasoningEffort, chat: cmp.Or(w.ConversationID, w.ThreadID, w.ID), parts: true, patient: w.patient}
	// More than one when the owner added to the message after an answer.
	var answers []string
	for first := true; ; first = false {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		if err := w.hear(); err != nil {
			return "", err
		}
		// A topic of the guide can bring tools along.
		var err error
		if query.Tools, err = w.toolSpecs(); err != nil {
			return "", err
		}
		// Not every model stops when it is told that this is the last step.
		if query.Choice = ""; w.callsLeft <= 1 && len(query.Tools) > 0 {
			query.Choice = "none"
		}
		if query.Messages, err = w.conversation(); err != nil {
			return "", err
		}
		if first {
			if err := s.fit(ctx, w, query); err != nil {
				return "", err
			}
		}
		if err := s.fewerPictures(ctx, w); err != nil {
			return "", err
		}
		if query.Messages, err = w.conversation(); err != nil {
			return "", err
		}
		if s.makeRoom(ctx, w, query) {
			if query.Messages, err = w.conversation(); err != nil {
				return "", err
			}
		}
		answer, before := w.journal.next()
		if !before {
			answer, err = s.askFor(ctx, w, query, stream)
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
			} else if partial := w.so.finishEarly(); partial != "" {
				// The model already produced text that filled the context window; keep it instead of throwing it away.
				answers = append(answers, partial)
				whole := strings.Join(answers, between)
				w.said = []byte(whole)
				return whole, nil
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
		if answer.Cut == "" {
			w.so.count = 0
		} else if more, err := w.goesOnAfter(answer); err != nil {
			return "", err
		} else if more {
			if !before {
				if err := w.journal.answered(answer); err != nil {
					return "", err
				}
			} else {
				w.so.gone = true // Folio started again, and so does what the browser shows.
			}
			continue
		}
		reply := answer.Content
		if len(answer.ToolCalls) > 0 {
			// The owner has read what came before the calls. It is no half sentence any more.
			if w.so.text != "" {
				w.so.text, w.so.gone = strings.TrimRight(w.so.text, " \n")+between, true
			}
			if reply, err = w.addResults(ctx, answer); err != nil {
				return "", err
			}
		}
		if reply != "" || len(answer.ToolCalls) == 0 {
			reply = w.so.all(reply)
			answers = append(answers, reply)
			if w.finished() {
				whole := strings.Join(answers, between)
				w.said = []byte(whole) // It can still be stopped.
				return whole, nil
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
func (w *work) conversation() ([]message, error) {
	prompt, err := w.prompt()
	if err != nil {
		return nil, err
	}
	return append(append(append(w.before(w.earlier), w.attempt.messages...), prompt), w.toolHistory...), nil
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
	return w.owned(string(text)), nil
}

// owned is a message of the owner, with the pictures that go along.
func (w *work) owned(text string) message {
	if len(w.media) == 0 {
		return message{Role: "user", Content: text}
	}
	return message{Role: "user", Content: append([]contentPart{textPart(text)}, w.media...)}
}
