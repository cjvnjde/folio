package ai

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json/v2"
	"fmt"
	"io"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
	"folio/internal/wire"
)

const (
	maxRequestBytes = 12 << 20
	// Finished runs stay for a browser that reconnects, not as a second chat
	// archive. The number is a bound for a very fast local provider.
	maxRuns  = 32
	keptRuns = 5 * time.Minute
)

type run struct {
	digest  [32]byte
	cancel  context.CancelCauseFunc
	name    string // of this attempt, for the IDs of its events
	frames  []frame
	wake    chan struct{}
	done    bool
	started time.Time
	expires time.Time
	// How many browsers follow it that can take its changes, and whether that is
	// settled: taken by one of them, or saved by the server.
	followers int
	// The event up to which the owner has seen it in a page.
	seen      int
	settled   chan struct{}
	isSettled bool
	// Why the server could not make its changes, or not all of them.
	unmade string
	// The messages that it is made of, if they waited, and whether it is too late to let
	// others wait for it.
	joined []string
	passed bool
	talk
	// What the run waits for from the browser, and from the owner.
	call     string
	answer   chan tools.CanvasResult
	question string
	allow    chan bool
	asked    *OwnerQuestion
	answers  chan OwnerAnswer
}

// notWaiting is the error for an answer that comes too late.
const notWaiting = "The assistant no longer waits for this."

// frame is an event as it is sent. One with a call wants an answer, which only
// makes sense while the run waits for it.
type frame struct {
	data []byte
	call string
}

func (s *Service) start(w http.ResponseWriter, r *http.Request) {
	if !s.Config().Configured {
		refuse(w, errDisabled)
		return
	}
	// The digest tells a repeated request from another one with the same ID,
	// so this needs the body as it was sent.
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBytes))
	if err != nil {
		wire.Fail(w, 413, "AI request is too large.")
		return
	}
	var q RunRequest
	if err := json.Unmarshal(body, &q, json.RejectUnknownMembers(true)); err != nil || !vault.ValidID(q.ID) {
		refuse(w, errRequest)
		return
	}
	digest := sha256.Sum256(body)
	result := RunStarted{ID: q.ID}
	if result.Sent, err = s.sentHere(q, digest); err != nil {
		refuse(w, errHistory)
		return
	} else if len(result.Sent) > 0 {
		wire.Write(w, 200, result)
		return
	}
	// Fast replay before re-reading mutable notes or thread anchors.
	s.mu.Lock()
	existing := s.runs[q.ID]
	s.mu.Unlock()
	if existing != nil {
		if existing.digest != digest {
			refuse(w, errReused)
			return
		}
		wire.Write(w, 200, result)
		return
	}
	if err := s.sentByBrowser(q.ID); err != nil {
		refuse(w, errHistory)
		return
	}
	job, err := s.prepare(q)
	if err != nil {
		refuse(w, err)
		return
	}
	if r.Context().Err() != nil {
		return
	}
	job.journal = s.journalOf(job.ID, nil)
	if err := s.launch(job, digest, body); err != nil {
		// The server can have been faster.
		if result.Sent, _ = s.sentHere(q, digest); len(result.Sent) == 0 {
			refuse(w, err)
			return
		}
	}
	wire.Write(w, 200, result)
}

func (s *Service) launch(job *work, digest [32]byte, body []byte) error {
	// A run that finishes after this is still in s.runs.
	seen, err := s.completed(job.ID)
	if err != nil {
		return errHistory
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if previous := s.runs[job.ID]; previous != nil {
		if previous.digest != digest {
			return errReused
		}
		return nil
	}
	// More runs can wait for the owner than can work. After a restart, they count as work
	// until they are at their question again.
	if err := s.capacity(); err != nil && !(job.resumed && err == errBusy) {
		return err
	}
	if seen {
		return requestError{409, "This request already completed. Check the conversation before sending again."}
	}
	// A run outlives its POST and those who follow it. DELETE and shutdown cancel the
	// actual upstream HTTP request. It has no deadline: a provider that is silent for
	// too long is asked again, and a run that goes in circles ends (room.go).
	ctx, stop := context.WithCancelCause(context.Background())
	r := &run{started: time.Now(), digest: digest, cancel: stop, name: rand.Text()[:8], settled: make(chan struct{}), joined: job.Joined}
	if len(s.runs) >= maxRuns {
		var oldest string
		for id, cached := range s.runs {
			if cached.done && (oldest == "" || cached.expires.Before(s.runs[oldest].expires)) {
				oldest = id
			}
		}
		delete(s.runs, oldest)
	}
	if job.inChat() {
		r.talk = talk{prompt: job.Prompt, added: job.added, open: true}
		if len(r.added) > 0 {
			r.append(RunEvent{Message: r.message()})
		}
	}
	s.runs[job.ID] = r
	s.active[r] = struct{}{}
	s.workers.Add(1)
	go s.execute(ctx, r, job, body)
	return nil
}

func (s *Service) execute(ctx context.Context, r *run, job *work, body []byte) {
	defer s.workers.Done()
	defer r.cancel(nil)
	for _, note := range []string{job.DocumentID, job.PageID} {
		if note != "" {
			s.workers.Go(func() { s.stopWithout(ctx, r, note) })
		}
	}
	answered := make(chan bool, 1)
	if s.untitled(job) {
		s.workers.Add(1)
		go s.entitle(job, answered)
	}
	final, reason := s.answer(ctx, r, job, body)
	if final.Error == "" && context.Cause(ctx) == errStopped {
		// The answer was just being saved. What it changed is not wanted any more, nor what
		// waited for it.
		if err := s.drop(context.Background(), job.ID); err != nil {
			log.Printf("ai run: %v", err)
		}
		s.takeNext(r, job.ID)
	}
	answered <- final.Error == ""
	defer s.talked.Ring()
	if final.Error != "" {
		final.Error += job.outcomeOfCalls()
		switch context.Cause(ctx) {
		case errClosing:
			// It goes on when the server starts again. Whoever follows it finds it then.
			s.leave(job.ID)
			s.mu.Lock()
			defer s.mu.Unlock()
			delete(s.active, r)
			r.done = true
			r.notify()
			return
		case errStopped:
			s.keepAttempt(job, "")
			s.forget(job.ID)
		default:
			s.keepAttempt(job, final.Error)
			// The text can say more than the error.
			s.fail(job.ID, failure{final.Error, reason})
		}
	}
	final.Done = true
	s.mu.Lock()
	delete(s.active, r)
	r.done, r.passed = true, final.Error != ""
	r.append(final)
	r.expires = time.Now().Add(keptRuns)
	// A browser that has just sent the message is about to follow it.
	followed := r.followers > 0 || time.Since(r.started) < 5*time.Second
	number := len(r.frames)
	s.mu.Unlock()
	time.AfterFunc(keptRuns, s.expire)
	if final.Error == "" {
		final.Error = s.settle(r, job.ID, followed && job.leaves)
		s.talked.Ring()
		if final.Error == "" && (s.passOn(r, job.ID, followed) || s.wentOn(job)) {
			return // The owner gets one notice, when all of it is done.
		}
		s.takeNext(r, job.ID)
	}
	s.tell(ctx, r, number, s.answerNotice(job, final))
}

// stopWithout stops a run when its note, or the one that was open, is deleted for good. The
// run has the text of it, and nobody could see one of its own note any more, answer its
// questions or stop it.
func (s *Service) stopWithout(ctx context.Context, r *run, note string) {
	changes, end := s.changed()
	defer end()
	for {
		if _, ok := s.docs.Lookup(note); !ok {
			r.cancel(errStopped)
			return
		}
		select {
		case <-changes:
		case <-ctx.Done():
			return
		}
	}
}

// answer asks the model and records what it said. Whatever goes wrong on the
// way, also a panic, becomes the error of the last event, so that the run ends
// for those who follow it.
func (s *Service) answer(ctx context.Context, r *run, job *work, body []byte) (final RunEvent, err error) {
	defer survive("AI run", func() { final, err = RunEvent{Error: errFault.Error()}, errFault })
	start, err := s.remember(job.RunRequest, body)
	s.talked.Ring()
	if err == nil && job.inChat() {
		if err = s.continueChat(ctx, job); err == nil {
			err = job.keepProjects()
			job.keepSkills()
		}
		job.withoutRepeats()
	}
	if job.NewPicture == nil {
		s.greet()
	}
	job.recall()
	job.ask = func(ctx context.Context, call tools.CanvasCall) (tools.CanvasResult, error) {
		if seen, ok := job.journal.canvas(); ok {
			return seen, seen.Problem()
		}
		seen, err := s.ask(ctx, r, call)
		if err == nil {
			job.journal.looked(seen)
		}
		return seen, err
	}
	job.more = func(most int) []Addition {
		s.mu.Lock()
		defer s.mu.Unlock()
		return r.take(most)
	}
	job.over = func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return r.end()
	}
	job.permit = func(ctx context.Context, q ServerQuestion) (bool, error) {
		return s.permit(ctx, r, job, q)
	}
	job.consult = func(ctx context.Context, q OwnerQuestion) (OwnerAnswer, error) {
		return s.consult(ctx, r, job, q)
	}
	job.studio = s.studio()
	job.given = job.sent
	job.patient = true
	send := func(e RunEvent) {
		s.mu.Lock()
		defer s.mu.Unlock()
		r.append(e)
	}
	switch {
	case err != nil:
	case job.NewPicture != nil:
		final, err = s.paintInto(ctx, job, send)
	default:
		final, err = s.generate(ctx, job, send)
	}
	if err == nil && job.inChat() && job.target == nil {
		if final.SoFar, err = s.soFar(ctx, job.ConversationID, final.Cost); err != nil {
			err = errHistory
		}
	}
	switch {
	case ctx.Err() != nil:
		final = RunEvent{Error: errStopped.Error()}
	case err != nil:
		final = RunEvent{Error: err.Error()}
	case s.record(job, start, final) != nil:
		final = RunEvent{Error: errHistory.Error()}
	}
	return final, err
}

// failure is an error with what the owner reads about it.
type failure struct {
	text string
	error
}

func (f failure) Error() string { return f.text }
func (f failure) Unwrap() error { return f.error }

// ask sends a call to the browser that follows the run and waits for its answer.
func (s *Service) ask(ctx context.Context, r *run, call tools.CanvasCall) (tools.CanvasResult, error) {
	call.ID = rand.Text()
	answer := make(chan tools.CanvasResult, 1)
	s.mu.Lock()
	r.call, r.answer = call.ID, answer
	r.append(RunEvent{Canvas: &call})
	s.mu.Unlock()
	select {
	case result := <-answer:
		return result, result.Problem()
	case <-ctx.Done():
		return tools.CanvasResult{}, ctx.Err()
	case <-time.After(s.answerTimeout):
		return tools.CanvasResult{}, tools.ErrNoAnswer
	}
}

// canvas takes the browser's answer to a call of a run.
func (s *Service) canvas(w http.ResponseWriter, req *http.Request) {
	var result tools.CanvasResult
	if !wire.Read(w, req, &result, maxRequestBytes) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.runs[req.PathValue("id")]
	if r == nil || r.answer == nil || r.call != req.PathValue("call") {
		wire.Fail(w, 404, "The run no longer waits for this.")
		return
	}
	r.answer <- result
	r.answer = nil
	wire.Write(w, 200, wire.Ack{OK: true})
}

// permit asks the owner whether a call may be made. No answer is a no.
func (s *Service) permit(ctx context.Context, r *run, job *work, q ServerQuestion) (bool, error) {
	q.ID = rand.Text()
	allow := make(chan bool, 1)
	s.mu.Lock()
	r.question, r.allow = q.ID, allow
	r.append(RunEvent{Ask: &q})
	number := len(r.frames)
	s.mu.Unlock()
	defer s.awaitOwner(ctx, r, number, s.permissionNotice(job, q))()
	select {
	case allowed := <-allow:
		return allowed, nil
	case <-ctx.Done():
		return false, ctx.Err()
	case <-time.After(s.ownerTimeout):
		return false, errNoOwner
	}
}

// awaitOwner tells the owner, and the list of chats, that a run waits for them, until the
// returned function is called.
func (s *Service) awaitOwner(ctx context.Context, r *run, number int, n Notice) func() {
	ctx, over := context.WithCancel(ctx)
	s.workers.Go(func() { s.tell(ctx, r, number, n) })
	s.talked.Ring()
	return func() {
		over()
		s.mu.Lock()
		r.allow, r.asked = nil, nil
		s.mu.Unlock()
		s.talked.Ring()
	}
}

// allow takes the owner's answer to whether a call may be made.
func (s *Service) allow(w http.ResponseWriter, req *http.Request) {
	var answer ServerPermission
	if !wire.Read(w, req, &answer, 256) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.runs[req.PathValue("id")]
	if r == nil || r.allow == nil || r.question != req.PathValue("call") {
		wire.Fail(w, 404, notWaiting)
		return
	}
	r.allow <- answer.Allow
	r.allow = nil
	r.seen = len(r.frames)
	wire.Write(w, 200, wire.Ack{OK: true})
}

func (s *Service) expire() {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for id, r := range s.runs {
		if r.done && !now.Before(r.expires) {
			delete(s.runs, id)
		}
	}
}

func (r *run) append(e RunEvent) {
	data, err := json.Marshal(e)
	if err != nil {
		data = []byte(`{"done":true,"error":"Invalid AI response encoding."}`)
	}
	f := frame{data: data}
	switch {
	case e.Canvas != nil:
		f.call = e.Canvas.ID
	case e.Ask != nil:
		f.call = e.Ask.ID
	case e.Question != nil:
		f.call = e.Question.ID
	}
	r.frames = append(r.frames, f)
	r.notify()
}

// waits tells whether the run still wants the answer to a call.
func (r *run) waits(call string) bool {
	return r.answer != nil && r.call == call || r.allow != nil && r.question == call || r.asked != nil && r.asked.ID == call
}

// waitsForOwner tells whether the run does nothing until the owner says something.
func (r *run) waitsForOwner() bool { return r.allow != nil || r.asked != nil }

// waiting is closed with the next event.
func (r *run) waiting() <-chan struct{} {
	if r.wake == nil {
		r.wake = make(chan struct{})
	}
	return r.wake
}

func (r *run) notify() {
	if r.wake != nil {
		close(r.wake)
		r.wake = nil
	}
}

func (s *Service) stop(w http.ResponseWriter, req *http.Request) {
	id := req.PathValue("id")
	s.mu.Lock()
	r := s.runs[id]
	running := r != nil && !r.done
	if r != nil {
		r.cancel(errStopped) // Also after its end, when a notice would come.
	}
	s.mu.Unlock()
	if !running {
		// It ended just now. What it changed is not wanted any more.
		if err := s.drop(req.Context(), id); err != nil {
			refuse(w, errHistory)
			return
		}
		s.close(r)
		s.takeNext(r, id) // Nor what waited for it.
		// Or it failed, and the owner doesn't want it to go on.
		res, err := s.db.ExecContext(req.Context(), `DELETE FROM ai_runs WHERE request_id=? AND error<>''`, id)
		if err != nil {
			refuse(w, errHistory)
			return
		}
		n, err := res.RowsAffected()
		if r == nil && (err != nil || n == 0) {
			wire.Fail(w, 404, "AI run not found.")
			return
		}
		if n > 0 {
			s.forget(id)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// events streams what a run does. A browser that only watches, because it can't
// take the changes, says so with ?watching.
func (s *Service) events(w http.ResponseWriter, req *http.Request) {
	s.mu.Lock()
	r := s.runs[req.PathValue("id")]
	s.mu.Unlock()
	if r == nil {
		wire.Fail(w, 404, "AI run expired or not found.")
		return
	}
	cursor, restarted := 0, false
	if last := req.Header.Get("Last-Event-ID"); last != "" {
		attempt, number, _ := strings.Cut(last, "-")
		n, err := strconv.Atoi(number)
		s.mu.Lock()
		invalid := err != nil || n < 0 || attempt == r.name && n > len(r.frames)
		s.mu.Unlock()
		if invalid {
			wire.Fail(w, 400, "Invalid event cursor.")
			return
		}
		if cursor = n; attempt != r.name {
			// The server started again since, and so did the events.
			cursor, restarted = 0, true
		}
	}
	following := 1
	if req.URL.Query().Has("watching") {
		following = 0
	}
	s.mu.Lock()
	r.followers += following
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		r.followers -= following
		s.mu.Unlock()
	}()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	out := http.NewResponseController(w)
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	if restarted {
		if _, err := fmt.Fprintf(w, "id: %s-0\ndata: {\"restarted\":true}\n\n", r.name); err != nil {
			return
		}
	}
	for {
		s.mu.Lock()
		if !r.done {
			r.waiting()
		}
		frames, wake, done := slices.Clone(r.frames[cursor:]), r.wake, r.done
		for i, f := range frames {
			if f.call != "" && !r.waits(f.call) {
				frames[i].data = nil
			}
		}
		s.mu.Unlock()
		// Never hold the lifecycle lock across network I/O.
		for _, f := range frames {
			cursor++
			if f.data == nil {
				continue
			}
			if _, err := fmt.Fprintf(w, "id: %s-%d\ndata: %s\n\n", r.name, cursor, f.data); err != nil {
				return
			}
		}
		if out.Flush() != nil || done {
			return
		}
		select {
		case <-req.Context().Done():
			return
		case <-wake:
		case <-keepalive.C:
			if _, err := io.WriteString(w, ": keepalive\n\n"); err != nil {
				return
			}
		}
	}
}
