package ai

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"

	"folio/internal/vault"
	"folio/internal/wire"
)

const maxRequestBytes = 12 << 20

type run struct {
	digest  [32]byte
	cancel  context.CancelFunc
	frames  [][]byte
	wake    chan struct{}
	done    bool
	expires time.Time
}

func (s *Service) start(w http.ResponseWriter, r *http.Request) {
	if !s.Config().Configured {
		wire.Fail(w, 503, "AI is not configured.")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBytes))
	if err != nil {
		wire.Fail(w, 413, "AI request is too large.")
		return
	}
	var q RunRequest
	if err := json.Unmarshal(body, &q, json.RejectUnknownMembers(true)); err != nil || !vault.ValidID(q.ID) {
		wire.Fail(w, 400, errRequest.Error())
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
			wire.Fail(w, 409, "Request ID already in use.")
			return
		}
		wire.Write(w, 200, result)
		return
	}
	job, err := s.prepare(q)
	if err != nil {
		status := 400
		if err == errSnapshot {
			status = 409
		}
		wire.Fail(w, status, err.Error())
		return
	}
	if r.Context().Err() != nil {
		return
	}
	if status, message := s.launch(job, digest); status != 0 {
		wire.Fail(w, status, message)
		return
	}
	wire.Write(w, 200, result)
}

func (s *Service) launch(job *work, digest [32]byte) (int, string) {
	// A run that finishes after this is still in s.runs.
	seen, err := s.completed(job.ID)
	if err != nil {
		return 500, errHistory.Error()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if previous := s.runs[job.ID]; previous != nil {
		if previous.digest != digest {
			return 409, "Request ID already in use."
		}
		return 0, ""
	}
	if status, message := s.capacity(); status != 0 {
		return status, message
	}
	if seen {
		return 409, "This request already completed. Check the conversation before sending again."
	}
	// A run outlives its POST and transient SSE disconnects. DELETE, shutdown
	// and this deadline cancel the actual upstream HTTP request.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	r := &run{digest: digest, cancel: cancel}
	// Bound cached results even with a very fast local provider.
	if len(s.runs) >= 32 {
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
	return 0, ""
}

func (s *Service) execute(ctx context.Context, r *run, job *work) {
	defer s.workers.Done()
	defer r.cancel()
	start := time.Now()
	var final RunEvent
	var err error
	if job.ThreadID == "" {
		err = s.prior(ctx, job)
	}
	if err == nil {
		final, err = s.generate(ctx, job, func(e RunEvent) {
			s.mu.Lock()
			r.append(e)
			s.mu.Unlock()
		})
	}
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		final = RunEvent{Error: "AI run timed out."}
	case ctx.Err() != nil:
		final = RunEvent{Error: "AI run canceled."}
	case err != nil:
		final = RunEvent{Error: err.Error()}
	case s.record(job.RunRequest, start, final) != nil:
		final = RunEvent{Error: errHistory.Error()}
	}
	final.Done = true
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.active, r)
	r.done = true
	r.append(final)
	// Keep a short reconnect window, not a second permanent chat archive.
	r.expires = time.Now().Add(5 * time.Minute)
	time.AfterFunc(5*time.Minute, s.expire)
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
