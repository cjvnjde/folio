package ai

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"

	"folio/internal/vault"
)

type event struct {
	Actions  []vaultAction `json:"actions,omitempty"`
	Delta    string        `json:"delta,omitempty"`
	Progress string        `json:"progress,omitempty"`
	Error    string        `json:"error,omitempty"`
	Done     bool          `json:"done,omitempty"`
	Reply    string        `json:"reply,omitempty"`
	Edits    []patch       `json:"edits,omitempty"`
}

type run struct {
	digest  [32]byte
	cancel  context.CancelFunc
	frames  [][]byte
	wake    chan struct{}
	done    bool
	expires time.Time
}

type config struct {
	Configured bool   `json:"configured"`
	Endpoint   string `json:"endpoint"`
	modelSettings
}

type Service struct {
	docs     documents
	web      webAccess
	db       *sql.DB
	provider provider
	maxCalls int
	modelKey [32]byte

	mu      sync.Mutex // guards config, run lifecycle and append-only frame lists
	config  config
	runs    map[string]*run
	active  map[*run]struct{} // includes synchronous provider requests
	closed  bool
	workers sync.WaitGroup
}

func New(_ string, store *vault.Store) (*Service, error) {
	p, calls := configuredProvider()
	s := &Service{
		docs: store, web: configuredWeb(), db: store.DB(), provider: p, maxCalls: calls,
		runs: make(map[string]*run), active: make(map[*run]struct{}),
	}
	if u, err := url.Parse(p.endpoint); err == nil && u.Host != "" {
		s.config.Endpoint = u.Scheme + "://" + u.Host
	}
	s.config.Configured = p.endpoint != "" && p.key != "" && calls > 0 && p.maxOutput > 0
	if _, err := s.db.Exec(schema + modelSchema); err != nil {
		return nil, err
	}
	if err := ensurePassages(s.db); err != nil {
		return nil, err
	}
	if err := ensureOutcome(s.db); err != nil {
		return nil, err
	}
	if s.config.Configured {
		s.modelKey = sha256.Sum256([]byte(p.endpoint))
		if err := s.loadModels(); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// Config returns a snapshot. Published model maps and slices are never mutated.
func (s *Service) Config() config {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.config
}

func (s *Service) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/ai/models", s.models)
	mux.HandleFunc("PUT /api/ai/models", s.models)
	mux.HandleFunc("POST /api/ai/runs", s.start)
	mux.HandleFunc("POST /api/ai/images", s.image)
	mux.HandleFunc("POST /api/ai/image-comment", s.imageComment)
	mux.HandleFunc("POST /api/ai/emoji", s.emoji)
	mux.HandleFunc("GET /api/ai/runs/{id}/events", s.events)
	mux.HandleFunc("DELETE /api/ai/runs/{id}", s.stop)
	mux.HandleFunc("PUT /api/ai/runs/{id}/outcome", s.outcome)
	mux.HandleFunc("GET /api/files/{id}/chat", s.chat)
}

func (s *Service) Close() {
	s.mu.Lock()
	s.closed = true
	for job := range s.active {
		job.cancel()
	}
	s.mu.Unlock()
	s.workers.Wait()
}

func respond(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.MarshalWrite(w, v)
}

func fail(w http.ResponseWriter, status int, message string) {
	respond(w, status, map[string]string{"error": message})
}

const maxRequestBytes = 12 << 20

func (s *Service) start(w http.ResponseWriter, r *http.Request) {
	if !s.Config().Configured {
		fail(w, 503, "AI is not configured.")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBytes))
	if err != nil {
		fail(w, 413, "AI request is too large.")
		return
	}
	var q request
	if err := json.Unmarshal(body, &q, json.RejectUnknownMembers(true)); err != nil || !vault.ValidID(q.ID) {
		fail(w, 400, errRequest.Error())
		return
	}
	digest := sha256.Sum256(body)
	result := map[string]string{"id": q.ID}
	// Fast replay before re-reading mutable notes or thread anchors.
	s.mu.Lock()
	existing := s.runs[q.ID]
	s.mu.Unlock()
	if existing != nil {
		if existing.digest != digest {
			fail(w, 409, "Request ID already in use.")
			return
		}
		respond(w, 200, result)
		return
	}
	job, err := s.prepare(q)
	if err != nil {
		status := 400
		if err == errSnapshot {
			status = 409
		}
		fail(w, status, err.Error())
		return
	}
	if r.Context().Err() != nil {
		return
	}
	if status, message := s.launch(job, digest); status != 0 {
		fail(w, status, message)
		return
	}
	respond(w, 200, result)
}

// Called with mu held, before admitting new work to the shared provider.
func (s *Service) capacity() (int, string) {
	if s.closed {
		return 503, "AI is shutting down."
	}
	if len(s.active) >= 4 {
		return 429, "Stop an active AI run before starting another."
	}
	return 0, ""
}

// Unlike streamed runs, synchronous requests end with their client connection.
func (s *Service) beginRequest(w http.ResponseWriter, r *http.Request) (context.Context, func()) {
	s.mu.Lock()
	if status, message := s.capacity(); status != 0 {
		s.mu.Unlock()
		fail(w, status, message)
		return nil, nil
	}
	ctx, cancel := context.WithCancel(r.Context())
	job := &run{cancel: cancel}
	s.active[job] = struct{}{}
	s.workers.Add(1)
	s.mu.Unlock()
	return ctx, func() {
		cancel()
		s.mu.Lock()
		delete(s.active, job)
		s.mu.Unlock()
		s.workers.Done()
	}
}

func (s *Service) launch(job *work, digest [32]byte) (int, string) {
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
	seen, err := s.completed(job.ID)
	if err != nil {
		return 500, errHistory.Error()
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
	var final event
	var err error
	if job.ThreadID == "" {
		err = s.prior(ctx, job)
	}
	if err == nil {
		final, err = s.generate(ctx, job, func(e event) {
			s.mu.Lock()
			r.append(e)
			s.mu.Unlock()
		})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.active, r)
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		final = event{Error: "AI run timed out."}
	case ctx.Err() != nil:
		final = event{Error: "AI run canceled."}
	case err != nil:
		final = event{Error: err.Error()}
	case s.record(job.request, start, final) != nil:
		final = event{Error: errHistory.Error()}
	}
	final.Done = true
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

func (r *run) append(e event) {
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
		fail(w, 404, "AI run not found.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) events(w http.ResponseWriter, req *http.Request) {
	cursor := 0
	if last := req.Header.Get("Last-Event-ID"); last != "" {
		n, err := strconv.Atoi(last)
		if err != nil || n < 0 {
			fail(w, 400, "Invalid event cursor.")
			return
		}
		cursor = n
	}
	s.mu.Lock()
	r := s.runs[req.PathValue("id")]
	invalid := r != nil && cursor > len(r.frames)
	s.mu.Unlock()
	if r == nil {
		fail(w, 404, "AI run expired or not found.")
		return
	}
	if invalid {
		fail(w, 400, "Invalid event cursor.")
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
