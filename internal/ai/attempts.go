package ai

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"log"
	"slices"
	"strings"
	"time"
)

// An answer that the owner stopped, or that failed, is not in the chat. But it can have
// read for an hour, and the next message is often the same one in other words. So the model
// gets what was done there, right before that message. The turn of the next answer takes it
// in, and it is as if there had been one message with two tries.
const attemptSchema = `
CREATE TABLE IF NOT EXISTS ai_attempts (
 seq INTEGER PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 document_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 parent TEXT NOT NULL,
 stopped INTEGER NOT NULL,
 transcript TEXT NOT NULL,
 topics TEXT NOT NULL,
 sent TEXT NOT NULL,
 finished INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_attempts_of_chat ON ai_attempts(conversation_id,parent);
CREATE TRIGGER IF NOT EXISTS ai_attempts_purged AFTER INSERT ON vault_purged BEGIN
 DELETE FROM ai_attempts WHERE document_id=NEW.id;
END;`

// attempt is what was done for a message without an answer, and for those before it that
// had none either.
type attempt struct {
	// Messages are what the model gets, and transcript what stays of them later. Only while
	// the provider can still have them, they are not the same.
	messages, transcript []message
	topics               []string
	sent                 sent
	stopped              bool // by the owner
	finished             time.Time
}

// warm tells whether the provider can still have it, and with it the chat before.
func (a attempt) warm(model string, within time.Duration) bool {
	return a.sent.Model == model && time.Since(a.finished) < within
}

// attemptBefore is the latest one at the place in the chat where this message is.
func (s *Service) attemptBefore(ctx context.Context, w *work) (a attempt, err error) {
	if w.ConversationID == "" {
		return attempt{}, nil
	}
	var transcript, topics, raw string
	var finished int64
	// The run itself can have failed before, and goes on now from its own steps.
	err = s.db.QueryRowContext(ctx, `SELECT stopped,transcript,topics,sent,finished FROM ai_attempts WHERE conversation_id=?1 AND document_id=?2 AND parent=?3 AND request_id<>?4
 AND seq<COALESCE((SELECT seq FROM ai_attempts WHERE request_id=?4),9e18) ORDER BY seq DESC LIMIT 1`, w.ConversationID, w.DocumentID, w.parent, w.ID).Scan(&a.stopped, &transcript, &topics, &raw, &finished)
	if errors.Is(err, sql.ErrNoRows) {
		return attempt{}, nil
	}
	if err != nil || json.Unmarshal([]byte(transcript), &a.transcript) != nil || json.Unmarshal([]byte(topics), &a.topics) != nil || json.Unmarshal([]byte(raw), &a.sent) != nil {
		return attempt{}, errHistory
	}
	for _, messages := range [][]message{a.transcript, a.sent.Messages} {
		if s.showAgain(ctx, messages) != nil {
			return attempt{}, errHistory
		}
	}
	a.finished = time.UnixMilli(finished)
	return a, nil
}

// keepAttempt keeps what a run did that has no answer. Why is what went wrong, or empty
// when the owner stopped it.
func (s *Service) keepAttempt(w *work, why string) {
	text := strings.TrimSpace(w.so.text + w.so.next(string(w.said)))
	if !w.inChat() || w.ConversationID == "" || w.target != nil || len(w.toolHistory) == 0 && text == "" {
		return // Then there is nothing to know but a message that the owner took back.
	}
	note := "This answer ended here with an error: " + why
	if why == "" {
		note = "The owner stopped this answer here." + w.outcomeOfCalls()
	}
	w.toolHistory = append(withResults(w.toolHistory), message{Role: "assistant", Content: strings.TrimSpace(text + "\n\n(" + note + " What it changed in the workspace and in your memory was not saved.)")})
	messages, err := w.transcript()
	if err != nil {
		log.Printf("ai run: %v", err)
		return
	}
	was, err := w.asSent(messages)
	pictures := album{}
	was.Messages = pictures.take(was.Messages)
	var data [3][]byte
	for i, part := range []any{pictures.take(messages), w.topics, was} {
		if err == nil {
			data[i], err = json.Marshal(part)
		}
	}
	if err == nil {
		err = s.saveAttempt(w, why == "", data, pictures)
	}
	if err != nil {
		log.Printf("ai run: %v", err)
	}
}

func (s *Service) saveAttempt(w *work, stopped bool, data [3][]byte, pictures album) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Its note can have been deleted for good meanwhile, which is why it stopped.
	if _, err := tx.Exec(`INSERT OR REPLACE INTO ai_attempts(request_id,document_id,conversation_id,parent,stopped,transcript,topics,sent,finished)
 SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9 WHERE NOT EXISTS(SELECT 1 FROM vault_purged WHERE id=?2)`,
		w.ID, w.DocumentID, w.ConversationID, w.parent, stopped, string(data[0]), string(data[1]), string(data[2]), time.Now().UnixMilli()); err != nil {
		return err
	}
	if err := pictures.save(tx, w.ID); err != nil {
		return err
	}
	return tx.Commit()
}

// withResults gives each call a result. A provider refuses a request where one is missing.
func withResults(messages []message) []message {
	at := len(messages) - 1
	for at >= 0 && messages[at].Role == "tool" {
		at--
	}
	if at < 0 || len(messages[at].ToolCalls) == 0 {
		return messages
	}
	for _, call := range messages[at].ToolCalls {
		if !slices.ContainsFunc(messages[at+1:], func(m message) bool { return m.ToolCallID == call.ID }) {
			messages = append(messages, message{Role: "tool", ToolCallID: call.ID, Content: `{"unfinished":"The answer ended before the result was there."}`})
		}
	}
	return messages
}

// takeUp puts an attempt before the message. The chat before it is warm when the provider
// can still have that. It returns what the instructions and tools were for the last request.
func (w *work) takeUp(a attempt, last sent, warm bool) sent {
	if len(a.transcript) == 0 {
		return last
	}
	a.messages = a.transcript
	if warm && len(a.sent.Messages) > 0 {
		a.messages, last = a.sent.Messages, a.sent
		// A topic of the guide holds for the whole chat.
		guides := map[string]bool{}
		for i := range a.messages {
			m := &a.messages[i]
			for _, call := range m.ToolCalls {
				guides[call.ID] = call.Function.Name == "guide"
			}
			if guides[m.ToolCallID] {
				m.later = "topic"
			}
		}
	} else if last.Model != "" {
		// The transcript doesn't have the topics that came with it.
		for _, topic := range a.topics {
			if !slices.Contains(last.Known, topic) {
				last.Known = append(last.Known, topic)
			}
		}
	}
	w.attempt, w.topics = a, a.topics
	return last
}
