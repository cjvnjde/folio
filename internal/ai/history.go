package ai

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"folio/internal/vault"
)

// The idempotency ledger holds no prompt or result. It survives both process
// restarts and history deletion, including for inline (non-chat) requests.
const schema = `
CREATE TABLE IF NOT EXISTS ai_completed (
 request_id TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS ai_turns (
 seq INTEGER PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 document_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 prompt TEXT NOT NULL,
 reply TEXT NOT NULL,
 started INTEGER NOT NULL,
 finished INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_conversations ON ai_turns(document_id,conversation_id,seq);
`

var errHistory = errors.New("Chat history is unavailable.")

type conversation struct {
	ID       string          `json:"id"`
	Messages []vault.Message `json:"messages"`
}

func (s *Service) record(q request, started time.Time, reply string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return errHistory
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`INSERT INTO ai_completed(request_id) VALUES (?)`, q.ID); err != nil {
		return errHistory
	}
	if q.ThreadID == "" {
		if _, err = tx.Exec(`INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished) VALUES (?,?,?,?,?,?,?)`, q.ID, q.DocumentID, q.ConversationID, q.Prompt, reply, started.UnixMilli(), time.Now().UnixMilli()); err != nil {
			return errHistory
		}
	}
	if tx.Commit() != nil {
		return errHistory
	}
	return nil
}

func (s *Service) prior(ctx context.Context, w *work) error {
	rows, err := s.db.QueryContext(ctx, `SELECT prompt,reply FROM ai_turns WHERE document_id=? AND conversation_id=? ORDER BY seq DESC LIMIT 7`, w.DocumentID, w.ConversationID)
	if err != nil {
		return errHistory
	}
	defer rows.Close()
	var messages []vault.Message
	for rows.Next() {
		var user, answer string
		if rows.Scan(&user, &answer) != nil {
			return errHistory
		}
		messages = append(messages, vault.Message{Author: "ai", Text: answer}, vault.Message{Author: "user", Text: user})
	}
	if rows.Err() != nil {
		return errHistory
	}
	slices.Reverse(messages)
	w.discussion(messages)
	return nil
}

func (s *Service) chat(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	doc, err := s.docs.Read(id)
	if err != nil || doc.Kind != "note" || doc.Deleted {
		fail(w, 404, "Note not found.")
		return
	}
	if r.Method == http.MethodDelete {
		s.clear(w, id)
		return
	}
	// Page by whole conversations so no prompt is separated from its answer.
	limit, offset := -1, 0
	query := r.URL.Query()
	if query.Has("limit") {
		limit, err = strconv.Atoi(query.Get("limit"))
		if err != nil || limit < 1 || limit > 200 {
			fail(w, 400, "Invalid chat limit.")
			return
		}
	}
	if query.Has("offset") {
		offset, err = strconv.Atoi(query.Get("offset"))
		if err != nil || offset < 0 {
			fail(w, 400, "Invalid chat offset.")
			return
		}
	}
	chats, err := s.conversations(r.Context(), id, limit, offset)
	if err != nil {
		fail(w, 500, errHistory.Error())
		return
	}
	respond(w, 200, chats)
}

func (s *Service) conversations(ctx context.Context, id string, limit, offset int) ([]conversation, error) {
	rows, err := s.db.QueryContext(ctx, `WITH recent AS (
 SELECT conversation_id,MAX(seq) AS last FROM ai_turns WHERE document_id=? GROUP BY conversation_id ORDER BY last DESC LIMIT ? OFFSET ?
) SELECT t.conversation_id,request_id,prompt,reply,started,finished FROM recent JOIN ai_turns t USING (conversation_id) WHERE document_id=? ORDER BY recent.last DESC,t.seq`, id, limit, offset, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var chats []conversation
	for rows.Next() {
		var cid, rid, prompt, reply string
		var start, end int64
		if err := rows.Scan(&cid, &rid, &prompt, &reply, &start, &end); err != nil {
			return nil, err
		}
		if len(chats) == 0 || chats[len(chats)-1].ID != cid {
			chats = append(chats, conversation{ID: cid})
		}
		chat := &chats[len(chats)-1]
		chat.Messages = append(chat.Messages,
			vault.Message{ID: rid + "-user", Author: "user", Text: prompt, At: time.UnixMilli(start).UTC()},
			vault.Message{ID: rid + "-ai", Author: "ai", Text: reply, At: time.UnixMilli(end).UTC()})
	}
	return chats, rows.Err()
}

func (s *Service) clear(w http.ResponseWriter, id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.runs {
		if r.page == id && !r.done {
			fail(w, 409, "Stop the active chat before clearing history.")
			return
		}
	}
	if _, err := s.db.Exec(`DELETE FROM ai_turns WHERE document_id=?`, id); err != nil {
		fail(w, 500, errHistory.Error())
		return
	}
	for key, r := range s.runs {
		if r.page == id {
			delete(s.runs, key)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) completed(id string) (bool, error) {
	var seen int
	err := s.db.QueryRow(`SELECT 1 FROM ai_completed WHERE request_id=?`, id).Scan(&seen)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return seen == 1, err
}
