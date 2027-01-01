package ai

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"

	"folio/internal/merge"
	"folio/internal/offset"
	"folio/internal/vault"
	"folio/internal/wire"
)

// The owner can write the next messages while the assistant still works on one. They
// wait in the browser, which sends them as one message when the answer is there. For the
// case that the app is closed by then, the browser keeps a copy of that message here,
// and the server starts it when no browser does.
const nextSchema = `
CREATE TABLE IF NOT EXISTS ai_next (
 run TEXT PRIMARY KEY,
 request_id TEXT NOT NULL,
 request TEXT NOT NULL
);`

// How many messages can wait as one.
const maxJoined = 100

var (
	errPassage   = errors.New("The passage changed.")
	errMeanwhile = errors.New("The chat went on with another message.")
)

// waits tells whether this can be a message that waits. It has no text of the note:
// that is read when its turn comes.
func (q RunRequest) waits() bool {
	return len(q.Joined) > 0 && q.Text == "" && q.Hash == "" && q.BaseRevision == 0 &&
		q.ThreadID == "" && q.Selection == nil && q.Picture == nil && q.NewPicture == nil && validRequest(q)
}

// keepNext keeps the message that waits for a run, in place of the one before.
func (s *Service) keepNext(w http.ResponseWriter, req *http.Request) {
	var q RunRequest
	if !wire.Read(w, req, &q, maxRequestBytes) {
		return
	}
	if !q.waits() {
		refuse(w, errRequest)
		return
	}
	data, err := json.Marshal(q)
	if err != nil {
		refuse(w, errRequest)
		return
	}
	id := req.PathValue("id")
	s.keeping.Lock()
	defer s.keeping.Unlock()
	s.mu.Lock()
	r := s.runs[id]
	late := r == nil || r.passed
	s.mu.Unlock()
	if late {
		wire.Fail(w, 404, "The answer is already there.")
		return
	}
	if _, err := s.db.ExecContext(req.Context(), `INSERT OR REPLACE INTO ai_next(run,request_id,request) VALUES (?,?,?)`, id, q.ID, string(data)); err != nil {
		refuse(w, errHistory)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// dropNext forgets the message that waits for a run. The owner removed it.
func (s *Service) dropNext(w http.ResponseWriter, req *http.Request) {
	if _, err := s.db.ExecContext(req.Context(), `DELETE FROM ai_next WHERE run=?`, req.PathValue("id")); err != nil {
		refuse(w, errHistory)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// passOn starts the message that waits for a run that is over. A browser that follows
// the run gets a moment to do it: there the owner sees what is sent. It is false when
// nothing waits any more.
func (s *Service) passOn(r *run, id string, followed bool) bool {
	var wait time.Duration
	if followed && s.hasNext(id) {
		wait = s.takeTimeout
	}
	select {
	case <-s.closing:
	case <-time.After(wait):
	}
	select {
	case <-s.closing: // Perhaps together with the end of the wait.
		return true // It starts together with the server.
	default:
	}
	q, ok := s.takeNext(r, id)
	return ok && s.startNext(q)
}

// wentOn tells whether a chat has another message after this answer already, because a
// browser sent it.
func (s *Service) wentOn(job *work) bool {
	if !job.inChat() {
		return false
	}
	if errors.Is(s.free(job.ConversationID, &job.ID), errMeanwhile) {
		return true
	}
	var later bool
	err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM ai_turns WHERE conversation_id=? AND parent=?)`, job.ConversationID, job.ID).Scan(&later)
	return err == nil && later
}

func (s *Service) hasNext(id string) bool {
	var there int
	return s.db.QueryRow(`SELECT 1 FROM ai_next WHERE run=?`, id).Scan(&there) == nil
}

// takeNext gives the message that waits for a run to the one who starts it. Nothing can
// wait for the run after this.
func (s *Service) takeNext(r *run, id string) (q RunRequest, ok bool) {
	s.keeping.Lock()
	defer s.keeping.Unlock()
	if r != nil {
		s.mu.Lock()
		r.passed = true
		s.mu.Unlock()
	}
	var request string
	err := s.db.QueryRow(`DELETE FROM ai_next WHERE run=? RETURNING request`, id).Scan(&request)
	if err == nil {
		err = json.Unmarshal([]byte(request), &q)
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		log.Printf("ai run: %v", err)
	}
	return q, err == nil
}

// startNext starts a message that waited, about the note as it is now. If that can't
// be, the message still waits in the browser.
func (s *Service) startNext(q RunRequest) bool {
	err := s.free(q.ConversationID, q.After)
	if err == nil {
		err = s.refresh(&q)
	}
	var body []byte
	if err == nil {
		body, err = json.Marshal(q)
	}
	var job *work
	if err == nil {
		job, err = s.prepare(q)
	}
	if err == nil {
		job.journal = s.journalOf(job.ID, nil)
		err = s.launch(job, sha256.Sum256(body), body)
	}
	if err != nil && !errors.Is(err, errReused) {
		log.Printf("ai run: a message that waits: %v", err)
	}
	return err == nil
}

// free fails when a chat has gone on with another message after the same answer. The
// browser that sent that one lets this one wait for it. What is on its way in another
// version of the chat is no reason. An answer that failed is over: the next message gives
// it up.
func (s *Service) free(conversation string, after *string) error {
	runs, err := s.unfinished(context.Background())
	if err == nil && slices.ContainsFunc(runs, func(r RunInfo) bool {
		return r.Error == "" && r.ThreadID == "" && r.ConversationID == conversation &&
			(after == nil || r.After == nil || *r.After == *after)
	}) {
		err = errMeanwhile
	}
	return err
}

// subjectOf returns the note ID that a waiting request is about, and whether its
// owner is a folder.
func (s *Service) subjectOf(q RunRequest) (note string, folder bool) {
	if q.DocumentID != "" {
		if e, ok := s.docs.Lookup(q.DocumentID); ok && e.Kind == vault.KindFolder {
			return q.PageID, true
		}
	}
	return q.noteID(), false
}

// refresh puts the note as it is now into a message that waited.
func (s *Service) refresh(q *RunRequest) error {
	if sent, err := time.Parse(time.RFC3339, q.Now); err == nil {
		q.Now = time.Now().In(sent.Location()).Format(time.RFC3339)
	}
	note, folder := s.subjectOf(*q)
	if note == "" {
		q.Hash = hashOf("")
		return nil
	}
	doc, err := s.docs.Read(note)
	if err != nil {
		return err
	}
	q.Text, q.BaseRevision, q.Hash = doc.Text, doc.Revision, hashOf(doc.Text)
	here := q.inPageFor(note, folder)
	for i, p := range q.Passages {
		if !slices.Contains(here, p) {
			continue
		}
		if quote, err := merge.Slice(q.Text, p.From, p.To); err == nil && quote == p.Quote {
			continue
		}
		// It moved. With several copies nobody knows which one is meant.
		at := strings.Index(q.Text, p.Quote)
		if at < 0 || strings.Contains(q.Text[at+1:], p.Quote) {
			return errPassage
		}
		q.Passages[i].From = offset.UTF16(q.Text[:at])
		q.Passages[i].To = q.Passages[i].From + offset.UTF16(p.Quote)
	}
	return nil
}

func hashOf(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// sentHere are the messages of a run that the server started itself, when a browser
// wants to start the same one. The digest is that of what the browser sent.
func (s *Service) sentHere(q RunRequest, digest [32]byte) ([]string, error) {
	if len(q.Joined) == 0 {
		return nil, nil
	}
	s.mu.Lock()
	r := s.runs[q.ID]
	s.mu.Unlock()
	if r != nil {
		if r.digest == digest {
			return nil, nil // The browser asks once more, because it got no answer.
		}
		return r.joined, nil
	}
	var data string
	err := s.db.QueryRow(`SELECT joined FROM ai_turns WHERE request_id=?`, q.ID).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	var joined []string
	if err == nil {
		err = json.Unmarshal([]byte(data), &joined)
	}
	if len(joined) == 0 {
		joined = []string{q.ID}
	}
	return joined, err
}

// sentByBrowser forgets a message that waits, because its browser sends it. To start a run
// must not have to wait until another one is saved, so this writes only if it has to.
func (s *Service) sentByBrowser(id string) error {
	var there bool
	err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM ai_next WHERE request_id=?)`, id).Scan(&there)
	if err == nil && there {
		_, err = s.db.Exec(`DELETE FROM ai_next WHERE request_id=?`, id)
	}
	return err
}

// passLeft starts what waited for an answer that was there when the server stopped.
func (s *Service) passLeft() error {
	if !s.Config().Configured {
		return nil
	}
	rows, err := s.db.Query(`SELECT run FROM ai_next WHERE run NOT IN (SELECT request_id FROM ai_runs) ORDER BY rowid`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, id := range ids {
		if q, ok := s.takeNext(nil, id); ok {
			s.startNext(q)
		}
	}
	return nil
}

func validJoined(q RunRequest) bool {
	return len(q.Joined) == 0 || q.Joined[0] == q.ID && len(q.Joined) <= maxJoined && vault.ValidID(q.ConversationID) &&
		!slices.ContainsFunc(q.Joined, func(id string) bool { return !vault.ValidID(id) })
}
