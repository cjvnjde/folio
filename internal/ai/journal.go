package ai

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"log"
	"net/http"
	"slices"
	"time"

	"folio/internal/tools"
	"folio/internal/wire"
)

// A run goes on without the browser that started it, and also after the server
// started again. For that its request is saved when it starts, and each step as
// soon as it is done. A server that finds such a run prepares it again and goes
// through the saved steps: what the model said and what the calls returned come
// from here, and only the changes are made once more, in the staged vault.
//
// When the run is over, history.go removes all of it in the transaction that
// saves the turn. saving.go has what happens to the changes then. A run that failed
// keeps its steps for a week, so that the owner can let it go on from there.
const journalSchema = `
CREATE TABLE IF NOT EXISTS ai_runs (
 request_id TEXT PRIMARY KEY,
 request TEXT NOT NULL,
 started INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 1,
 error TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ai_steps (
 request_id TEXT NOT NULL,
 number INTEGER NOT NULL,
 step TEXT NOT NULL,
 PRIMARY KEY(request_id,number)
);
CREATE TABLE IF NOT EXISTS ai_added (
 seq INTEGER PRIMARY KEY,
 request_id TEXT NOT NULL,
 id TEXT NOT NULL,
 prompt TEXT NOT NULL,
 UNIQUE(request_id,id)
);
CREATE TRIGGER IF NOT EXISTS ai_added_gone AFTER DELETE ON ai_runs BEGIN
 DELETE FROM ai_added WHERE request_id=OLD.request_id;
END;
-- The request has the text of the note, so it goes with a note that is deleted for good.
CREATE TRIGGER IF NOT EXISTS ai_runs_purged AFTER INSERT ON vault_purged BEGIN
 DELETE FROM ai_steps WHERE request_id IN (SELECT request_id FROM ai_runs WHERE json_extract(request,'$.documentId')=NEW.id);
 DELETE FROM ai_runs WHERE json_extract(request,'$.documentId')=NEW.id;
END;`

const (
	// A run that ends the server each time must not do so forever.
	maxAttempts = 3
	// The error of a run that failed waits so long for a browser that shows it.
	keptFailures = 7 * 24 * time.Hour
)

// Why a run stopped before its end.
var (
	errStopped = errors.New("AI run canceled.")
	errClosing = errors.New("Folio is shutting down.")
	// The files are not any more what they were for the first attempt.
	errChanged = errors.New("Your notes changed since this answer began, so it can't go on from there. Continue starts it again.")
	errCrashed = errors.New("Folio stopped several times during this answer.")
)

// journal is what a run did so far.
type journal struct {
	save   func(number int, s logged) error
	before []logged // the steps from before the server started again
	number int      // of the current step, from 1
	heard  int      // additions that the model gets with the next answer
	step   logged
	spent  []spending // on summaries of the chat, since the last answer
	// What the browser said about canvases during the current call, and what it
	// said then if the call is made again.
	canvases, earlier []tools.CanvasResult
}

// logged is one step: an answer of the model with the calls in it.
type logged struct {
	// Heard is how many additions of the owner the model got just before it.
	Heard  int        `json:"heard,omitzero"`
	Answer completion `json:"answer"`
	Calls  []result   `json:"calls,omitempty"`
	// Spent is what went into summaries of the chat before the answer. They are not
	// made again. Without an answer, that is all there is of the step.
	Spent []spending `json:"spent,omitempty"`
}

// result is what the model gets for one call.
type result struct {
	// Content is empty while nobody knows what became of the call.
	Content string        `json:"content,omitempty"`
	Later   string        `json:"later,omitempty"`
	Media   []tools.Media `json:"media,omitempty"`
	// Received are the pictures of an MCP server.
	Received []received `json:"received,omitempty"`
	Reply    string     `json:"reply,omitempty"`
	Failed   bool       `json:"failed,omitzero"`
	// Canvases are what the browser answered during the call.
	Canvases []tools.CanvasResult `json:"canvases,omitempty"`
	// Server is the call, if it went to an MCP server.
	Server *ServerCall `json:"server,omitempty"`
	// Spent is what other models did for the call.
	Spent []spending `json:"spent,omitempty"`
	// Helped are the helpers of the call that are back, in the order in which they
	// came. As long as there is no Content, others are still out.
	Helped []helped `json:"helped,omitempty"`
	// Asked is when the owner was asked something, while they have not answered, and
	// Waited how many seconds that took them.
	Asked  time.Time `json:"asked,omitzero"`
	Waited int       `json:"waited,omitzero"`
	// Key tells circle that a call was made before. The Content can have a remark.
	Key string `json:"key,omitempty"`
}

// next begins a step. It returns the answer of the model, if that is known.
func (j *journal) next() (completion, bool) {
	if j == nil {
		return completion{}, false
	}
	j.number++
	j.step = logged{Heard: j.heard}
	if len(j.before) == 0 {
		return completion{}, false
	}
	j.step, j.before, j.heard = j.before[0], j.before[1:], 0
	return j.step.Answer, true
}

// undo takes back that a step began, because it did not come to an answer.
func (j *journal) undo() {
	if j != nil {
		j.number--
	}
}

// answered notes what the model wants, before anything of it is done.
func (j *journal) answered(answer completion) error {
	if j == nil || len(j.step.Answer.ToolCalls) > 0 {
		return nil
	}
	j.step.Answer, j.step.Spent, j.heard, j.spent = answer, j.spent, 0, nil
	return j.write()
}

// summed notes what a summary took. It comes before the next step.
func (j *journal) summed(one spending) error {
	if j == nil {
		return nil
	}
	if len(j.before) > 0 {
		j.before[0].Spent = append(j.before[0].Spent, one)
		return nil // It is saved with its calls.
	}
	j.spent = append(j.spent, one)
	return j.save(j.number+1, logged{Spent: j.spent})
}

// known is the saved result of a call of this step. An empty one is of a call
// that was under way when the server stopped.
func (j *journal) known(at int) (result, bool) {
	if j == nil || at >= len(j.step.Calls) {
		return result{}, false
	}
	return j.step.Calls[at], true
}

// done keeps the result of a call. The step is saved with its last one, or by write.
func (j *journal) done(at int, r result) {
	if j == nil {
		return
	}
	if r.Canvases == nil {
		r.Canvases = j.canvases
	}
	j.canvases, j.earlier = nil, nil
	if at < len(j.step.Calls) {
		j.step.Calls[at] = r // The results after it are of calls that are not made again.
	} else {
		j.step.Calls = append(j.step.Calls, r)
	}
}

func (j *journal) write() error {
	if j == nil {
		return nil
	}
	return j.save(j.number, j.step)
}

// canvas is the next answer of the browser from before, if there is one.
func (j *journal) canvas() (tools.CanvasResult, bool) {
	if j == nil || len(j.earlier) == 0 {
		return tools.CanvasResult{}, false
	}
	seen := j.earlier[0]
	j.earlier = j.earlier[1:]
	return seen, true
}

func (j *journal) looked(r tools.CanvasResult) {
	if j != nil {
		j.canvases = append(j.canvases, r)
	}
}

// journalOf saves the steps of a run from here on.
func (s *Service) journalOf(id string, before []logged) *journal {
	var spent []spending
	if last := len(before) - 1; last >= 0 && before[last].Answer.Content == "" && before[last].Answer.Cut == "" && len(before[last].Answer.ToolCalls) == 0 {
		before, spent = before[:last], before[last].Spent
	}
	return &journal{before: before, spent: spent, save: func(number int, step logged) error {
		data, err := json.Marshal(step)
		if err == nil {
			_, err = s.db.Exec(`INSERT INTO ai_steps(request_id,number,step) VALUES (?,?,?) ON CONFLICT DO UPDATE SET step=excluded.step`, id, number, string(data))
		}
		if err != nil {
			log.Printf("ai run: %v", err)
			return errHistory
		}
		return nil
	}}
}

// remember saves the request of a run that starts, and returns when that was. One
// that goes on is there. In its place, the answers that failed there are given up, and
// so are the old ones of all chats: a server can go on for months without Resume.
func (s *Service) remember(q RunRequest, body []byte) (time.Time, error) {
	var started int64
	id, there, at := q.ID, `COALESCE(NULLIF(json_extract(request,'$.conversationId'),''),request_id)`, q.ConversationID
	if q.ThreadID != "" {
		there, at = `json_extract(request,'$.threadId')`, q.ThreadID
	}
	if _, err := s.db.Exec(`DELETE FROM ai_runs WHERE error<>'' AND `+there+`=?`, at); err != nil {
		return time.Now(), errHistory
	}
	if err := s.forgetOld(); err != nil {
		return time.Now(), errHistory
	}
	if err := s.db.QueryRow(`INSERT INTO ai_runs(request_id,request,started) VALUES (?,?,?) ON CONFLICT DO UPDATE SET request=request RETURNING started`, id, string(body), time.Now().UnixMilli()).Scan(&started); err != nil {
		return time.Now(), errHistory
	}
	return time.UnixMilli(started), nil
}

// forgetOld removes the runs that failed long ago, and the steps that belong to no run.
func (s *Service) forgetOld() error {
	before := time.Now().Add(-keptFailures).UnixMilli()
	_, err := s.db.Exec(`DELETE FROM ai_runs WHERE error<>'' AND started<?;
 DELETE FROM ai_attempts WHERE finished<?;
 DELETE FROM ai_steps WHERE request_id NOT IN (SELECT request_id FROM ai_runs)`, before, before)
	return err
}

// forget removes a run that needs no other attempt.
func (s *Service) forget(id string) {
	if _, err := s.db.Exec(`DELETE FROM ai_steps WHERE request_id=?; DELETE FROM ai_runs WHERE request_id=?; DELETE FROM ai_next WHERE run=?`, id, id, id); err != nil {
		log.Printf("ai run: %v", err)
	}
}

// dropEmptyFailedRuns removes failed chat runs that never completed a step, so
// fixing provider credentials or models clears stale errors immediately. Runs
// with saved progress (steps) and comment-thread runs stay so the owner can
// continue them.
func (s *Service) dropEmptyFailedRuns(ctx context.Context) {
	res, err := s.db.ExecContext(ctx, `DELETE FROM ai_runs
 WHERE error<>''
   AND COALESCE(json_extract(request,'$.threadId'),'')=''
   AND json_extract(request,'$.newPicture') IS NULL
   AND NOT EXISTS (SELECT 1 FROM ai_steps WHERE ai_steps.request_id=ai_runs.request_id)`)
	if err != nil {
		log.Printf("ai run: %v", err)
		return
	}
	if n, _ := res.RowsAffected(); n > 0 {
		s.talked.Ring()
	}
}

// fail keeps a run with its error in the list, and with its steps. The owner can let
// it go on, send another message instead or put the error away.
func (s *Service) fail(id string, reason error) {
	if errors.Is(reason, errChanged) {
		if _, err := s.db.Exec(`DELETE FROM ai_steps WHERE request_id=?`, id); err != nil {
			log.Printf("ai run: %v", err)
		}
	}
	// The owner looks at it first, before the message that waits for it goes out.
	if _, err := s.db.Exec(`UPDATE ai_runs SET error=? WHERE request_id=?; DELETE FROM ai_next WHERE run=?`, reason.Error(), id, id); err != nil {
		log.Printf("ai run: %v", err)
	}
}

// leave takes back an attempt that ends with the server and not the other way around.
func (s *Service) leave(id string) {
	if _, err := s.db.Exec(`UPDATE ai_runs SET attempts=attempts-1 WHERE request_id=?`, id); err != nil {
		log.Printf("ai run: %v", err)
	}
}

// goOn lets a run that failed go on from its last step.
func (s *Service) goOn(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var request, failure string
	err := s.db.QueryRowContext(r.Context(), `SELECT request,error FROM ai_runs WHERE request_id=?`, id).Scan(&request, &failure)
	if errors.Is(err, sql.ErrNoRows) {
		wire.Fail(w, 404, "This answer can't go on any more. Send the message again.")
		return
	}
	if err != nil {
		refuse(w, errHistory)
		return
	}
	if failure == "" {
		wire.Write(w, 200, RunStarted{ID: id}) // It does already.
		return
	}
	if _, err := s.db.ExecContext(r.Context(), `UPDATE ai_runs SET error='',attempts=1 WHERE request_id=?`, id); err != nil {
		refuse(w, errHistory)
		return
	}
	s.mu.Lock()
	if old := s.runs[id]; old != nil && old.done {
		delete(s.runs, id)
	}
	s.mu.Unlock()
	if err := s.again(id, []byte(request), false); err != nil {
		s.fail(id, err)
		refuse(w, err)
		return
	}
	wire.Write(w, 200, RunStarted{ID: id})
}

// Resume goes on with what the server had not finished when it stopped. Call it
// before the first request comes in, so that no browser misses its run.
func (s *Service) Resume() error {
	if err := s.forgetOld(); err != nil {
		return err
	}
	if err := s.saveLeft(); err != nil {
		return err
	}
	type attempt struct {
		id, request string
		number      int
	}
	rows, err := s.db.Query(`SELECT request_id,request,attempts FROM ai_runs WHERE error='' ORDER BY started`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var list []attempt
	for rows.Next() {
		var a attempt
		if err := rows.Scan(&a.id, &a.request, &a.number); err != nil {
			return err
		}
		list = append(list, a)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, a := range list {
		if a.number >= maxAttempts {
			s.giveUp(a.id, a.request, errCrashed)
			continue
		}
		if _, err := s.db.Exec(`UPDATE ai_runs SET attempts=attempts+1 WHERE request_id=?`, a.id); err != nil {
			return err
		}
		if err := s.again(a.id, []byte(a.request), true); err != nil {
			s.giveUp(a.id, a.request, err)
		}
	}
	s.greet()
	return s.passLeft()
}

// giveUp ends a run that can't go on after a restart. The owner hears of it as of any
// other that failed.
func (s *Service) giveUp(id, request string, reason error) {
	s.fail(id, reason)
	var q RunRequest
	if err := json.Unmarshal([]byte(request), &q); err != nil {
		log.Printf("ai run: %v", err)
		return
	}
	if q.inChat() {
		q.ConversationID = cmp.Or(q.ConversationID, id)
	}
	s.tellLeft(q, reason.Error())
}

// tellLeft tells the owner what went wrong with a run that the last server left.
func (s *Service) tellLeft(q RunRequest, problem string) {
	job := &work{RunRequest: q}
	s.workers.Go(func() { s.tell(context.Background(), &run{}, 1, s.answerNotice(job, RunEvent{Error: problem})) })
}

func (s *Service) again(id string, body []byte, resumed bool) error {
	cfg := s.Config()
	if !cfg.Configured {
		return errDisabled
	}
	var q RunRequest
	if err := json.Unmarshal(body, &q); err != nil {
		return errRequest
	}
	// If the original model or thinking level is no longer enabled after a
	// provider or model change, fall back to the workspace default so Continue
	// can recover instead of failing with HTTP 400.
	if q.NewPicture == nil && q.Model != "" {
		if levels, ok := cfg.Models[q.Model]; !ok {
			if cfg.Model != "" {
				q.Model = ""
				q.ReasoningEffort = ""
			}
		} else if q.ReasoningEffort != "" && !slices.Contains(levels, q.ReasoningEffort) {
			q.ReasoningEffort = ""
		}
	}
	job, err := s.prepare(q)
	if err != nil {
		return err
	}
	rows, err := s.db.Query(`SELECT step FROM ai_steps WHERE request_id=? ORDER BY number`, id)
	if err != nil {
		return errHistory
	}
	defer rows.Close()
	var steps []logged
	for rows.Next() {
		var data string
		var step logged
		if rows.Scan(&data) != nil || json.Unmarshal([]byte(data), &step) != nil {
			return errHistory
		}
		steps = append(steps, step)
	}
	if rows.Err() != nil {
		return errHistory
	}
	rows.Close()
	if job.added, err = s.addedTo(id); err != nil {
		return errHistory
	}
	for _, step := range steps {
		job.spent = append(job.spent, step.Spent...)
	}
	job.journal, job.resumed = s.journalOf(id, steps), resumed
	return s.launch(job, sha256.Sum256(body), body)
}

// listRuns shows a browser what goes on without it, and what failed.
func (s *Service) listRuns(w http.ResponseWriter, r *http.Request) {
	list, err := s.unfinished(r.Context())
	if err != nil {
		refuse(w, errHistory)
		return
	}
	wire.Write(w, 200, list)
}

// unfinished are the runs that go on, and those that failed and can go on.
func (s *Service) unfinished(ctx context.Context) ([]RunInfo, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT request,started,error,COALESCE((SELECT group_concat(prompt,char(10,10)) FROM (SELECT prompt FROM ai_added WHERE request_id=r.request_id ORDER BY seq)),'') FROM ai_runs r ORDER BY started`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []RunInfo{}
	for rows.Next() {
		var request, failure, added string
		var started int64
		var q RunRequest
		if err := rows.Scan(&request, &started, &failure, &added); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(request), &q); err != nil {
			return nil, err
		}
		conversation := q.ConversationID
		if q.inChat() && conversation == "" {
			conversation = q.ID
		}
		if added != "" {
			q.Prompt += between + added
		}
		list = append(list, RunInfo{
			ID: q.ID, DocumentID: q.DocumentID, PageID: q.PageID, ThreadID: q.ThreadID, ConversationID: conversation,
			Prompt: q.Prompt, Passages: q.Passages, Open: q.Open, After: q.After, NewPicture: q.NewPicture != nil, Joined: q.Joined, At: time.UnixMilli(started).UTC(), Error: failure,
		})
	}
	return list, rows.Err()
}
