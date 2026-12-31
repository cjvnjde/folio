package ai

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"log"
	"net/http"
	"slices"
	"strconv"
	"time"

	"folio/internal/vault"
	"folio/internal/wire"
)

// The idempotency ledger survives restarts, also for answers to comments. Those
// have no conversation, and a turn only for what they changed in the note.
const historySchema = `
CREATE TABLE IF NOT EXISTS ai_completed (
 request_id TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS ai_turns (
 seq INTEGER PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 document_id TEXT NOT NULL,
 page_id TEXT NOT NULL DEFAULT '',
 conversation_id TEXT NOT NULL,
 prompt TEXT NOT NULL,
 reply TEXT NOT NULL,
 outcome TEXT NOT NULL DEFAULT '',
 started INTEGER NOT NULL,
 finished INTEGER NOT NULL,
 passages TEXT NOT NULL DEFAULT '[]',
 transcript TEXT NOT NULL DEFAULT '',
 topics TEXT NOT NULL DEFAULT '[]',
 summary TEXT NOT NULL DEFAULT '',
 calls TEXT NOT NULL DEFAULT '[]',
 tasks TEXT NOT NULL DEFAULT '[]',
 edits TEXT NOT NULL DEFAULT '[]',
 activity TEXT NOT NULL DEFAULT '[]',
 remembered TEXT NOT NULL DEFAULT '[]',
 parent TEXT NOT NULL DEFAULT '',
 cost TEXT NOT NULL DEFAULT '[]',
 sources TEXT NOT NULL DEFAULT '[]',
 sent TEXT NOT NULL DEFAULT '',
 context_used INTEGER NOT NULL DEFAULT 0,
 context_limit INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ai_conversations ON ai_turns(document_id,conversation_id,seq);
`

// The browser has not said yet what it did with the proposed changes.
const outcomePending Outcome = "pending"

// openHistory creates the tables, or upgrades those of an earlier version.
func openHistory(db *sql.DB) error {
	if _, err := db.Exec(historySchema); err != nil {
		return err
	}
	for _, column := range []struct{ name, definition string }{
		{"passages", `TEXT NOT NULL DEFAULT '[]'`},
		{"outcome", `TEXT NOT NULL DEFAULT ''`},
		// What the model got and did for the message, for those that follow.
		{"transcript", `TEXT NOT NULL DEFAULT ''`},
		// The topics of the guide that the chat has loaded by then.
		{"topics", `TEXT NOT NULL DEFAULT '[]'`},
		// What stands for the chat up to this turn since it was compacted.
		{"summary", `TEXT NOT NULL DEFAULT ''`},
		// The calls to MCP servers, from before they were part of the activity.
		{"calls", `TEXT NOT NULL DEFAULT '[]'`},
		// The scheduled tasks that the answer wrote, for the owner to turn on.
		{"tasks", `TEXT NOT NULL DEFAULT '[]'`},
		// What an answer to a comment changed in the note, for the owner to compare. An
		// answer in a chat had it here before it was part of the activity.
		{"edits", `TEXT NOT NULL DEFAULT '[]'`},
		// What the assistant did, for the owner to read.
		{"activity", `TEXT NOT NULL DEFAULT '[]'`},
		// The lines of memory that it saved or forgot.
		{"remembered", `TEXT NOT NULL DEFAULT '[]'`},
		// What the models did for the answer.
		{"cost", `TEXT NOT NULL DEFAULT '[]'`},
		// What the answer cites, and whether the quotes are there.
		{"sources", `TEXT NOT NULL DEFAULT '[]'`},
		// The turn as the model got it, while its provider can still have it.
		{"sent", `TEXT NOT NULL DEFAULT ''`},
		// The messages that this one was made of, if several waited.
		{"joined", `TEXT NOT NULL DEFAULT '[]'`},
		// The note that the message was about, if that is not the one of the chat.
		{"page_id", `TEXT NOT NULL DEFAULT ''`},
		// Context window usage and limit after this answer.
		{"context_used", `INTEGER NOT NULL DEFAULT 0`},
		{"context_limit", `INTEGER NOT NULL DEFAULT 0`},
	} {
		if _, err := ensureColumn(db, "ai_turns", column.name, column.definition); err != nil {
			return err
		}
	}
	// The request of the turn that this one follows, or nothing for the first. Before
	// a message could have several versions, that was the one before it.
	added, err := ensureColumn(db, "ai_turns", "parent", `TEXT NOT NULL DEFAULT ''`)
	if err != nil || !added {
		return err
	}
	_, err = db.Exec(`UPDATE ai_turns AS t SET parent=COALESCE((SELECT request_id FROM ai_turns WHERE document_id=t.document_id AND conversation_id=t.conversation_id AND seq<t.seq ORDER BY seq DESC LIMIT 1),'') WHERE conversation_id<>''`)
	return err
}

func ensureColumn(db *sql.DB, table, name, definition string) (added bool, err error) {
	var present bool
	if err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name=?)`, table, name).Scan(&present); err != nil || present {
		return false, err
	}
	_, err = db.Exec(`ALTER TABLE ` + table + ` ADD COLUMN ` + name + ` ` + definition)
	return err == nil, err
}

// Never replay an unconfirmed success, including in the model's next turn.
const recordedReply = `CASE outcome
 WHEN 'pending' THEN 'Changes proposed. Application unconfirmed.'
 WHEN 'skipped' THEN 'Changes skipped. Nothing was applied.'
 WHEN 'partial' THEN 'Some changes were applied. Check the affected notes.'
 ELSE reply END`

func (s *Service) outcome(w http.ResponseWriter, r *http.Request) {
	var q EditOutcome
	if !wire.Read(w, r, &q, 256) {
		return
	}
	if !slices.Contains([]Outcome{OutcomeApplied, OutcomeSkipped, OutcomePartial}, q.Outcome) {
		wire.Fail(w, 400, "Invalid edit outcome.")
		return
	}
	n, err := s.report(r.Context(), r.PathValue("id"), q.Outcome)
	if err != nil {
		refuse(w, errHistory)
		return
	}
	if n == 0 {
		wire.Fail(w, 409, "No matching proposed edit.")
		return
	}
	wire.Write(w, 200, q)
}

// report keeps what a browser did with the changes that it took. It returns 0
// when there were none.
func (s *Service) report(ctx context.Context, id string, outcome Outcome) (int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var changed int64
	for _, query := range []struct {
		text string
		args []any
	}{
		{`UPDATE ai_turns SET outcome=? WHERE request_id=? AND outcome IN (?,?)`, []any{outcome, id, outcomePending, outcome}},
		{`DELETE FROM ai_unsaved WHERE request_id=? AND taken NOT IN ('',?)`, []any{id, byServer}},
	} {
		res, err := tx.ExecContext(ctx, query.text, query.args...)
		if err != nil {
			return 0, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return 0, err
		}
		changed += n
	}
	return changed, tx.Commit()
}

func (s *Service) record(w *work, started time.Time, final RunEvent) error {
	q := w.RunRequest
	tx, err := s.db.Begin()
	if err != nil {
		return errHistory
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`INSERT INTO ai_completed(request_id) VALUES (?)`, q.ID); err != nil {
		return errHistory
	}
	// It needs no other attempt from here on.
	for _, table := range []string{"ai_runs", "ai_steps"} {
		if _, err = tx.Exec(`DELETE FROM `+table+` WHERE request_id=?`, q.ID); err != nil {
			return errHistory
		}
	}
	if left := w.unsavedOf(started, final); !left.empty() {
		w.leaves = true
		data, err := json.Marshal(left)
		if err != nil {
			return errHistory
		}
		if _, err = tx.Exec(`INSERT INTO ai_unsaved(request_id,changes) VALUES (?,?)`, q.ID, string(data)); err != nil {
			return errHistory
		}
	}
	var outcome Outcome
	if len(final.Edits)+len(final.Actions) > 0 {
		outcome = outcomePending
	}
	if q.ThreadID != "" {
		// A new size or a drawing leaves nothing to compare, and neither does a picture.
		changed := slices.DeleteFunc(slices.Clone(final.Edits), func(e ProposedEdit) bool {
			return e.Layout != nil || e.Draw != nil || w.about != nil
		})
		// The messages themselves are in the threads of the note.
		if len(changed)+len(w.activity) > 0 {
			edits, err := json.Marshal(changed)
			if err != nil {
				return errHistory
			}
			activity, err := json.Marshal(w.activity)
			if err != nil {
				return errHistory
			}
			if _, err = tx.Exec(`INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished,outcome,edits,activity) VALUES (?,?,'','','',?,?,?,?,?)`,
				q.ID, q.DocumentID, started.UnixMilli(), time.Now().UnixMilli(), outcome, string(edits), string(activity)); err != nil {
				return errHistory
			}
		}
	}
	if q.inChat() {
		refs, err := json.Marshal(q.Passages)
		if err != nil {
			return errHistory
		}
		messages, err := w.transcript()
		if err != nil {
			return errHistory
		}
		pictures := album{}
		transcript, err := json.Marshal(pictures.take(messages))
		if err != nil {
			return errHistory
		}
		kept, err := w.asSent()
		if err != nil {
			return errHistory
		}
		kept.Messages, kept.Page = pictures.take(kept.Messages), w.leftPage()
		sent, err := json.Marshal(kept)
		if err != nil {
			return errHistory
		}
		cost, err := json.Marshal(final.Cost)
		if err != nil {
			return errHistory
		}
		sources, err := json.Marshal(final.Sources)
		if err != nil {
			return errHistory
		}
		// The turn has in it what was tried before.
		if _, err = tx.Exec(`DELETE FROM ai_attempts WHERE conversation_id=? AND document_id=? AND parent=?`, q.ConversationID, q.DocumentID, w.parent); err != nil {
			return errHistory
		}
		// Nobody needs those of other chats any more after a while.
		if _, err = tx.Exec(`UPDATE ai_turns SET sent='' WHERE sent<>'' AND conversation_id NOT IN (SELECT conversation_id FROM ai_turns WHERE finished>?)`, time.Now().Add(-s.warm).UnixMilli()); err != nil {
			return errHistory
		}
		topics, err := json.Marshal(w.topics)
		if err != nil {
			return errHistory
		}
		activity, err := json.Marshal(w.activity)
		if err != nil {
			return errHistory
		}
		tasks, err := json.Marshal(final.Tasks)
		if err != nil {
			return errHistory
		}
		if err := w.saveMemory(tx, time.Now()); err != nil {
			return errHistory
		}
		remembered, err := json.Marshal(w.savedMemory())
		if err != nil {
			return errHistory
		}
		var several []string
		if len(q.Joined) > 1 {
			several = q.Joined
		}
		joined, err := json.Marshal(several)
		if err != nil {
			return errHistory
		}
		if _, err = tx.Exec(`INSERT INTO ai_turns(request_id,document_id,page_id,conversation_id,prompt,reply,started,finished,passages,outcome,transcript,topics,activity,tasks,remembered,parent,cost,sources,sent,joined,context_used,context_limit) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			q.ID, q.DocumentID, q.PageID, q.ConversationID, q.Prompt, final.Reply, started.UnixMilli(), time.Now().UnixMilli(), string(refs), outcome, string(transcript), string(topics), string(activity), string(tasks), string(remembered), w.parent, string(cost), string(sources), string(sent), string(joined), final.ContextUsed, final.ContextLimit); err != nil {
			return errHistory
		}
		if err := pictures.save(tx, q.ID); err != nil {
			return errHistory
		}
	}
	if tx.Commit() != nil {
		return errHistory
	}
	// The answer is there now, and nobody would make its changes if the run failed here.
	// The owner can turn on a task themselves.
	if err := s.made(w); err != nil {
		log.Printf("scheduled tasks: %v", err)
	}
	return nil
}

// parentOf is the turn that a new message follows: the one that it names, or the
// last one of the chat. It is empty for the first message.
func (s *Service) parentOf(q RunRequest) (string, error) {
	if q.After != nil && *q.After == "" {
		return "", nil
	}
	query, args := `SELECT request_id FROM ai_turns WHERE document_id=? AND conversation_id=?`, []any{q.DocumentID, q.ConversationID}
	if q.After != nil {
		query, args = query+` AND request_id=?`, append(args, *q.After)
	}
	var parent string
	err := s.db.QueryRow(query+` ORDER BY seq DESC LIMIT 1`, args...).Scan(&parent)
	switch {
	case errors.Is(err, sql.ErrNoRows) && q.After == nil:
		return "", nil
	case errors.Is(err, sql.ErrNoRows):
		return "", errAfter
	case err != nil:
		return "", errHistory
	}
	return parent, nil
}

// prior are the turns of a chat that the model gets with the next message, and the
// topics of the guide that it has loaded. last is the turn that the message follows.
// The first turn can have a summary, which stands for all before. If the provider of
// the model can still have the chat in its cache, the turns are as they were sent, and
// it also returns how the last one was. Lately tells that it got the chat again after that.
func (s *Service) prior(ctx context.Context, last, model string, lately bool) ([]turn, []string, sent, error) {
	rows, err := s.db.QueryContext(ctx, `WITH RECURSIVE path(seq,parent,summary) AS (
 SELECT seq,parent,summary FROM ai_turns WHERE request_id=? AND request_id<>''
 UNION ALL
 SELECT t.seq,t.parent,t.summary FROM path p JOIN ai_turns t ON t.request_id=p.parent WHERE p.summary=''
) SELECT request_id,prompt,`+recordedReply+`,transcript,topics,summary,sent,finished FROM ai_turns WHERE seq IN (SELECT seq FROM path) ORDER BY seq`, last)
	if err != nil {
		return nil, nil, sent{}, errHistory
	}
	defer rows.Close()
	var turns []turn
	var topics []string
	var asSent []sent
	warm := false // which only the latest turn tells
	for rows.Next() {
		var t turn
		var transcript, loaded, raw string
		var finished int64
		if rows.Scan(&t.id, &t.prompt, &t.reply, &transcript, &loaded, &t.summary, &raw, &finished) != nil {
			return nil, nil, sent{}, errHistory
		}
		if transcript != "" && json.Unmarshal([]byte(transcript), &t.transcript) != nil {
			return nil, nil, sent{}, errHistory
		}
		topics = nil // The latest turn has them all.
		if json.Unmarshal([]byte(loaded), &topics) != nil {
			return nil, nil, sent{}, errHistory
		}
		var was sent
		if raw != "" && json.Unmarshal([]byte(raw), &was) != nil {
			return nil, nil, sent{}, errHistory
		}
		warm = was.Model == model && (lately || time.Since(time.UnixMilli(finished)) < s.warm)
		turns, asSent = append(turns, t), append(asSent, was)
	}
	if rows.Err() != nil {
		return nil, nil, sent{}, errHistory
	}
	rows.Close()
	if warm {
		for i, was := range asSent {
			if len(was.Messages) > 0 {
				turns[i].transcript, turns[i].left = was.Messages, was.Page
			}
		}
	}
	for _, t := range turns {
		if t.summary == "" && s.showAgain(ctx, t.transcript) != nil {
			return nil, nil, sent{}, errHistory
		}
	}
	if warm {
		return turns, topics, asSent[len(asSent)-1], nil
	}
	// From now on it is the transcripts that the provider has.
	for i, t := range turns {
		if asSent[i].Model == "" {
			continue
		}
		if _, err := s.db.ExecContext(ctx, `UPDATE ai_turns SET sent='' WHERE request_id=?`, t.id); err != nil {
			return nil, nil, sent{}, errHistory
		}
	}
	return turns, topics, sent{}, nil
}

// noteOf is the live note in the address of a request. Without one it answers itself.
func (s *Service) noteOf(w http.ResponseWriter, r *http.Request) (id string, ok bool) {
	id = r.PathValue("id")
	doc, err := s.docs.Read(id)
	if err != nil || doc.Kind != vault.KindNote || doc.Deleted {
		wire.Fail(w, 404, "Note not found.")
		return "", false
	}
	return id, true
}

// ownerOf is the live note or folder in the address of a chat history request.
func (s *Service) ownerOf(w http.ResponseWriter, r *http.Request) (id string, ok bool) {
	id = r.PathValue("id")
	entry, found := s.docs.Lookup(id)
	if !found || entry.Deleted || (entry.Kind != vault.KindNote && entry.Kind != vault.KindFolder) {
		wire.Fail(w, 404, "Note not found.")
		return "", false
	}
	return id, true
}

func (s *Service) chat(w http.ResponseWriter, r *http.Request) {
	id, ok := s.ownerOf(w, r)
	if !ok {
		return
	}
	// Page by whole conversations so no prompt is separated from its answer.
	limit, offset := -1, 0
	var err error
	query := r.URL.Query()
	if query.Has("limit") {
		limit, err = strconv.Atoi(query.Get("limit"))
		if err != nil || limit < 1 || limit > 200 {
			wire.Fail(w, 400, "Invalid chat limit.")
			return
		}
	}
	if query.Has("offset") {
		offset, err = strconv.Atoi(query.Get("offset"))
		if err != nil || offset < 0 {
			wire.Fail(w, 400, "Invalid chat offset.")
			return
		}
	}
	chats, err := s.conversations(r.Context(), id, "", limit, offset)
	if err != nil {
		refuse(w, errHistory)
		return
	}
	wire.Write(w, 200, chats)
}

// conversations are the chats of a note, or those without one, the latest first. Of
// all chats, or of only one.
func (s *Service) conversations(ctx context.Context, id, only string, limit, offset int) ([]Conversation, error) {
	owner, err := s.personal(ctx)
	if err != nil {
		return nil, err
	}
	memory := make(map[string]Memory, len(owner.Memories))
	for _, m := range owner.Memories {
		memory[m.ID] = m
	}
	note, _ := s.docs.Lookup(id)
	rows, err := s.db.QueryContext(ctx, `WITH recent AS (
 SELECT conversation_id,MAX(seq) AS last FROM ai_turns WHERE document_id=?1 AND conversation_id<>'' AND ?2 IN ('',conversation_id) GROUP BY conversation_id ORDER BY last DESC LIMIT ?3 OFFSET ?4
) SELECT t.conversation_id,COALESCE((SELECT title FROM ai_chats WHERE id=t.conversation_id),''),request_id,page_id,prompt,`+recordedReply+`,started,finished,passages,summary,calls,tasks,activity,remembered,parent,cost,sources,joined,outcome,edits,context_used,context_limit FROM recent JOIN ai_turns t USING (conversation_id) WHERE document_id=?1 ORDER BY recent.last DESC,t.seq`, id, only, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var chats []Conversation
	var sum ChatCost // of the current one
	for rows.Next() {
		var cid, title, rid, page, prompt, reply, did, parent, paid, cited, with string
		var start, end int64
		var ctxUsed, ctxLimit int
		var refs, summary, made, wrote, saved, edited string
		var outcome Outcome
		var passages []Passage
		var calls []ServerCall
		var tasks []string
		var activity []Activity
		var lines []Remembered
		var cost []ModelCost
		var sources []Source
		var joined []string
		if err := rows.Scan(&cid, &title, &rid, &page, &prompt, &reply, &start, &end, &refs, &summary, &made, &wrote, &did, &saved, &parent, &paid, &cited, &with, &outcome, &edited, &ctxUsed, &ctxLimit); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(paid), &cost); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(with), &joined); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(cited), &sources); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(did), &activity); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(saved), &lines); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(wrote), &tasks); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(made), &calls); err != nil {
			return nil, err
		}
		for _, call := range calls {
			activity = append(activity, Activity{Kind: ActivityKindServer, Text: "Used", Server: &call})
		}
		if outcome != OutcomeApplied && outcome != OutcomePartial {
			activity = uncompared(activity)
		} else if activity, err = withEdits(activity, edited, note.Path); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(refs), &passages); err != nil {
			return nil, err
		}
		if len(chats) == 0 || chats[len(chats)-1].ID != cid {
			chats = append(chats, Conversation{ID: cid, Title: title})
			sum = ChatCost{Exact: true}
		}
		sum = sum.plus(cost)
		soFar := sum
		chat := &chats[len(chats)-1]
		var after *string
		if parent != "" {
			parent += "-ai"
		}
		if n := len(chat.Messages); n > 0 && chat.Messages[n-1].ID != parent {
			after = &parent
		}
		chat.Messages = append(chat.Messages,
			ChatMessage{Message: vault.Message{ID: rid + "-user", Author: "user", Text: prompt, At: time.UnixMilli(start).UTC()}, PageID: page, Passages: passages, After: after, Joined: joined},
			ChatMessage{Message: vault.Message{ID: rid + "-ai", Author: "ai", Text: reply, At: time.UnixMilli(end).UTC()}, Summary: summary, Activity: activity, Tasks: tasks, Remembered: remembered(lines, memory), Sources: sources, Cost: cost, SoFar: &soFar, ContextUsed: ctxUsed, ContextLimit: ctxLimit})
	}
	return chats, rows.Err()
}

// withEdits adds what an older answer changed in its note, which was apart from the
// activity then. path is where the note is now.
func withEdits(activity []Activity, raw, path string) ([]Activity, error) {
	var edits []ProposedEdit
	if err := json.Unmarshal([]byte(raw), &edits); err != nil || len(edits) == 0 {
		return activity, err
	}
	at := slices.IndexFunc(activity, func(one Activity) bool {
		return one.Kind == ActivityKindWrite && one.Text == "Edited" && one.Path == path
	})
	if at < 0 {
		// The note has another name now, or the answer is from before the activity.
		at = len(activity)
		activity = append(activity, Activity{Kind: ActivityKindWrite, Text: "Edited this note"})
	}
	for _, e := range edits {
		activity[at].Changes = append(activity[at].Changes, TextChange{Before: e.Expected, After: e.Replacement})
	}
	return activity, nil
}

func (s *Service) chatEdits(w http.ResponseWriter, r *http.Request) {
	id, ok := s.noteOf(w, r)
	if !ok {
		return
	}
	edits, err := s.edits(r.Context(), id)
	if err != nil {
		refuse(w, errHistory)
		return
	}
	wire.Write(w, 200, edits)
}

// edits are the changes of answers to comments that were made, by the ID of the answer.
func (s *Service) edits(ctx context.Context, document string) (AnswerEdits, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT request_id,edits FROM ai_turns WHERE document_id=? AND conversation_id='' AND edits NOT IN ('[]','null') AND outcome IN (?,?)`, document, OutcomeApplied, OutcomePartial)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	made := AnswerEdits{}
	for rows.Next() {
		var id, raw string
		var edits []ProposedEdit
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(raw), &edits); err != nil {
			return nil, err
		}
		made[id+"-ai"] = edits
	}
	return made, rows.Err()
}

func (s *Service) commentActivity(w http.ResponseWriter, r *http.Request) {
	id, ok := s.noteOf(w, r)
	if !ok {
		return
	}
	did, err := s.didInComments(r.Context(), id)
	if err != nil {
		refuse(w, errHistory)
		return
	}
	wire.Write(w, 200, did)
}

// didInComments is what the assistant did for its answers to comments, by the ID of
// the answer.
func (s *Service) didInComments(ctx context.Context, document string) (AnswerActivity, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT request_id,activity,outcome FROM ai_turns WHERE document_id=? AND conversation_id='' AND activity NOT IN ('[]','null')`, document)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	all := AnswerActivity{}
	for rows.Next() {
		var id, raw string
		var outcome Outcome
		var did []Activity
		if err := rows.Scan(&id, &raw, &outcome); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(raw), &did); err != nil {
			return nil, err
		}
		if outcome != OutcomeApplied && outcome != OutcomePartial {
			did = uncompared(did)
		}
		all[id+"-ai"] = did
	}
	return all, rows.Err()
}

func (s *Service) completed(id string) (bool, error) {
	var seen int
	err := s.db.QueryRow(`SELECT 1 FROM ai_completed WHERE request_id=?`, id).Scan(&seen)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return seen == 1, err
}
