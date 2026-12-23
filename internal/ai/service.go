package ai

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"sync"
	"time"

	"folio/internal/vault"
	"folio/internal/wire"
)

type Service struct {
	docs     documents
	web      webAccess
	db       *sql.DB
	provider provider
	maxCalls int
	modelKey [32]byte
	// How long a picture, an image comment or emoji may take. A chat run streams
	// its answer and has its own, longer limit.
	requestTimeout time.Duration

	saving  sync.Mutex // serializes changes of the model settings
	mu      sync.Mutex // guards what follows, never held during I/O
	config  Config
	runs    map[string]*run
	active  map[*run]struct{} // includes synchronous provider requests
	closed  bool
	workers sync.WaitGroup
}

func New(_ string, store *vault.Store) (*Service, error) {
	p, calls := configuredProvider()
	s := &Service{
		docs: store, web: configuredWeb(), db: store.DB(), provider: p, maxCalls: calls, requestTimeout: 3 * time.Minute,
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
func (s *Service) Config() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.config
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
		wire.Fail(w, status, message)
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.requestTimeout)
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

// failRequest tells why the provider did not serve a synchronous request.
func failRequest(ctx context.Context, w http.ResponseWriter, err error) {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		err = errTimeout
	}
	wire.Fail(w, http.StatusBadGateway, err.Error())
}
