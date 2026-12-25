package ai

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
	"folio/internal/wire"
)

const (
	maxRequestBytes = 12 << 20
	runLimit        = 10 * time.Minute
	// Finished runs stay for a browser that reconnects, not as a second chat
	// archive. The number is a bound for a very fast local provider.
	maxRuns  = 32
	keptRuns = 5 * time.Minute
)

type run struct {
	digest  [32]byte
	cancel  context.CancelFunc
	frames  [][]byte
	wake    chan struct{}
	done    bool
	expires time.Time
	// What the run waits for from the browser, and from the owner.
	call     string
	answer   chan tools.CanvasResult
	question string
	allow    chan bool
	// The deadline of the run stands still while the owner thinks.
	deadline *time.Timer
	left     time.Duration
	since    time.Time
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
	job, err := s.prepare(q)
	if err != nil {
		refuse(w, err)
		return
	}
	if r.Context().Err() != nil {
		return
	}
	if err := s.launch(job, digest); err != nil {
		refuse(w, err)
		return
	}
	wire.Write(w, 200, result)
}

func (s *Service) launch(job *work, digest [32]byte) error {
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
	if err := s.capacity(); err != nil {
		return err
	}
	if seen {
		return requestError{409, "This request already completed. Check the conversation before sending again."}
	}
	// A run outlives its POST and transient SSE disconnects. DELETE, shutdown
	// and this deadline cancel the actual upstream HTTP request.
	ctx, stop := context.WithCancelCause(context.Background())
	r := &run{digest: digest, cancel: func() { stop(nil) }, left: runLimit, since: time.Now()}
	r.deadline = time.AfterFunc(runLimit, func() { stop(context.DeadlineExceeded) })
	if len(s.runs) >= maxRuns {
		var oldest string
		for id, cached := range s.runs {
			if cached.done && (oldest == "" || cached.expires.Before(s.runs[oldest].expires)) {
				oldest = id
			}
		}
		delete(s.runs, oldest)
	}
	s.runs[job.ID] = r
	s.active[r] = struct{}{}
	s.workers.Add(1)
	go s.execute(ctx, r, job)
	return nil
}

func (s *Service) execute(ctx context.Context, r *run, job *work) {
	defer s.workers.Done()
	defer r.cancel()
	defer r.deadline.Stop()
	final := s.answer(ctx, r, job)
	if final.Error != "" {
		final.Error += job.outcomeOfCalls()
	}
	final.Done = true
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.active, r)
	r.done = true
	r.append(final)
	r.expires = time.Now().Add(keptRuns)
	time.AfterFunc(keptRuns, s.expire)
}

// answer asks the model and records what it said. Whatever goes wrong on the
// way, also a panic, becomes the error of the last event, so that the run ends
// for those who follow it.
func (s *Service) answer(ctx context.Context, r *run, job *work) (final RunEvent) {
	defer survive("AI run", func() { final = RunEvent{Error: errFault.Error()} })
	start := time.Now()
	var err error
	if job.inChat() {
		job.earlier, job.topics, err = s.prior(ctx, job.DocumentID, job.ConversationID)
	}
	job.recall()
	job.ask = func(ctx context.Context, call tools.CanvasCall) (tools.CanvasResult, error) {
		return s.ask(ctx, r, call)
	}
	job.permit = func(ctx context.Context, q ServerQuestion) (bool, error) {
		return s.permit(ctx, r, q)
	}
	if err == nil {
		final, err = s.generate(ctx, job, func(e RunEvent) {
			s.mu.Lock()
			defer s.mu.Unlock()
			r.append(e)
		})
	}
	switch {
	case errors.Is(context.Cause(ctx), context.DeadlineExceeded):
		final = RunEvent{Error: "AI run timed out."}
	case ctx.Err() != nil:
		final = RunEvent{Error: "AI run canceled."}
	case err != nil:
		final = RunEvent{Error: err.Error()}
	case s.record(job, start, final) != nil:
		final = RunEvent{Error: errHistory.Error()}
	}
	return final
}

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
func (s *Service) permit(ctx context.Context, r *run, q ServerQuestion) (bool, error) {
	q.ID = rand.Text()
	allow := make(chan bool, 1)
	s.mu.Lock()
	r.question, r.allow = q.ID, allow
	r.append(RunEvent{Ask: &q})
	s.mu.Unlock()
	if r.deadline.Stop() {
		r.left -= time.Since(r.since)
		defer func() {
			r.since = time.Now()
			r.deadline.Reset(r.left)
		}()
	}
	defer func() {
		s.mu.Lock()
		r.allow = nil
		s.mu.Unlock()
	}()
	select {
	case allowed := <-allow:
		return allowed, nil
	case <-ctx.Done():
		return false, ctx.Err()
	case <-time.After(s.ownerTimeout):
		return false, errNoOwner
	}
}

// allow takes the owner's answer to a question of a run.
func (s *Service) allow(w http.ResponseWriter, req *http.Request) {
	var answer ServerPermission
	if !wire.Read(w, req, &answer, 256) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.runs[req.PathValue("id")]
	if r == nil || r.allow == nil || r.question != req.PathValue("call") {
		wire.Fail(w, 404, "The assistant no longer waits for this.")
		return
	}
	r.allow <- answer.Allow
	r.allow = nil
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
	r.frames = append(r.frames, data)
	if r.wake != nil {
		close(r.wake)
		r.wake = nil
	}
}

func (s *Service) stop(w http.ResponseWriter, req *http.Request) {
	s.mu.Lock()
	r := s.runs[req.PathValue("id")]
	if r != nil && !r.done {
		r.cancel()
	}
	s.mu.Unlock()
	if r == nil {
		wire.Fail(w, 404, "AI run not found.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) events(w http.ResponseWriter, req *http.Request) {
	cursor := 0
	if last := req.Header.Get("Last-Event-ID"); last != "" {
		n, err := strconv.Atoi(last)
		if err != nil || n < 0 {
			wire.Fail(w, 400, "Invalid event cursor.")
			return
		}
		cursor = n
	}
	s.mu.Lock()
	r := s.runs[req.PathValue("id")]
	invalid := r != nil && cursor > len(r.frames)
	s.mu.Unlock()
	if r == nil {
		wire.Fail(w, 404, "AI run expired or not found.")
		return
	}
	if invalid {
		wire.Fail(w, 400, "Invalid event cursor.")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	out := http.NewResponseController(w)
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	for {
		s.mu.Lock()
		if !r.done && r.wake == nil {
			r.wake = make(chan struct{})
		}
		frames, wake, done := r.frames[cursor:], r.wake, r.done
		s.mu.Unlock()
		// Frames are immutable. Never hold the lifecycle lock across network I/O.
		for _, frame := range frames {
			cursor++
			if _, err := fmt.Fprintf(w, "id: %d\ndata: %s\n\n", cursor, frame); err != nil {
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
