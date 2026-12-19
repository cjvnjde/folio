package ai

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"folio/internal/vault"
)

// The idempotency ledger survives restarts, including for inline requests
// that have no associated chat turn.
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
 outcome TEXT NOT NULL DEFAULT '',
 started INTEGER NOT NULL,
 finished INTEGER NOT NULL,
 passages TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS ai_conversations ON ai_turns(document_id,conversation_id,seq);
`

var errHistory = errors.New("Chat history is unavailable.")

// Page references belong to private chat history and are purged with the turn.
func ensurePassages(db *sql.DB) error {
	var present bool
	if err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('ai_turns') WHERE name='passages')`).Scan(&present); err != nil || present {
		return err
	}
	_, err := db.Exec(`ALTER TABLE ai_turns ADD COLUMN passages TEXT NOT NULL DEFAULT '[]'`)
	return err
}

type chatMessage struct {
	vault.Message
	Passages []passage `json:"passages,omitempty"`
}

type conversation struct {
	ID       string        `json:"id"`
	Messages []chatMessage `json:"messages"`
}

func ensureOutcome(db *sql.DB) error {
	var present bool
	if err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('ai_turns') WHERE name='outcome')`).Scan(&present); err != nil || present {
		return err
	}
	_, err := db.Exec(`ALTER TABLE ai_turns ADD COLUMN outcome TEXT NOT NULL DEFAULT ''`)
	return err
}

// Never replay an unconfirmed success, including in the model's next turn.
const recordedReply = `CASE outcome
 WHEN 'pending' THEN 'Changes proposed. Application unconfirmed.'
 WHEN 'skipped' THEN 'Changes skipped. Nothing was applied.'
 WHEN 'partial' THEN 'Some changes were applied. Check the affected notes.'
 ELSE reply END`

func (s *Service) outcome(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Outcome string `json:"outcome"`
	}
	if json.UnmarshalRead(http.MaxBytesReader(w, r.Body, 256), &q, json.RejectUnknownMembers(true)) != nil || (q.Outcome != "applied" && q.Outcome != "skipped" && q.Outcome != "partial") {
		fail(w, 400, "Invalid edit outcome.")
		return
	}
	res, err := s.db.ExecContext(r.Context(), `UPDATE ai_turns SET outcome=? WHERE request_id=? AND outcome IN ('pending',?)`, q.Outcome, r.PathValue("id"), q.Outcome)
	if err != nil {
		fail(w, 500, errHistory.Error())
		return
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		fail(w, 409, "No matching proposed edit.")
		return
	}
	respond(w, 200, q)
}

func (s *Service) record(q request, started time.Time, final event) error {
	tx, err := s.db.Begin()
	if err != nil {
		return errHistory
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`INSERT INTO ai_completed(request_id) VALUES (?)`, q.ID); err != nil {
		return errHistory
	}
	if q.ThreadID == "" {
		outcome := ""
		if len(final.Edits)+len(final.Actions) > 0 {
			outcome = "pending"
		}
		refs, err := json.Marshal(q.Passages)
		if err != nil {
			return errHistory
		}
		if _, err = tx.Exec(`INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished,passages,outcome) VALUES (?,?,?,?,?,?,?,?,?)`, q.ID, q.DocumentID, q.ConversationID, q.Prompt, final.Reply, started.UnixMilli(), time.Now().UnixMilli(), string(refs), outcome); err != nil {
			return errHistory
		}
	}
	if tx.Commit() != nil {
		return errHistory
	}
	return nil
}

func (s *Service) prior(ctx context.Context, w *work) error {
	// Retain the complete prompt in history, but don't load megabytes of old
	// instructions to build a bounded discussion. One extra byte lets discussion
	// discard an oversized message rather than forwarding a truncated string.
	rows, err := s.db.QueryContext(ctx, `SELECT substr(CAST(prompt AS BLOB),1,?),`+recordedReply+`
 FROM ai_turns WHERE document_id=? AND conversation_id=? ORDER BY seq DESC LIMIT 7`, discussionBytes+1, w.DocumentID, w.ConversationID)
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
) SELECT t.conversation_id,request_id,prompt,`+recordedReply+`,started,finished,passages FROM recent JOIN ai_turns t USING (conversation_id) WHERE document_id=? ORDER BY recent.last DESC,t.seq`, id, limit, offset, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var chats []conversation
	for rows.Next() {
		var cid, rid, prompt, reply string
		var start, end int64
		var refs string
		var passages []passage
		if err := rows.Scan(&cid, &rid, &prompt, &reply, &start, &end, &refs); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(refs), &passages); err != nil {
			return nil, err
		}
		if len(chats) == 0 || chats[len(chats)-1].ID != cid {
			chats = append(chats, conversation{ID: cid})
		}
		chat := &chats[len(chats)-1]
		chat.Messages = append(chat.Messages,
			chatMessage{Message: vault.Message{ID: rid + "-user", Author: "user", Text: prompt, At: time.UnixMilli(start).UTC()}, Passages: passages},
			chatMessage{Message: vault.Message{ID: rid + "-ai", Author: "ai", Text: reply, At: time.UnixMilli(end).UTC()}})
	}
	return chats, rows.Err()
}

func (s *Service) completed(id string) (bool, error) {
	var seen int
	err := s.db.QueryRow(`SELECT 1 FROM ai_completed WHERE request_id=?`, id).Scan(&seen)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return seen == 1, err
}
