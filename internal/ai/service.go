package ai

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"net/http"
	"net/url"
	"sync"
	"time"

	"folio/internal/mcpclient"
	"folio/internal/tools"
	"folio/internal/vault"
)

// How many runs and other requests may use the provider at once.
const maxActive = 4

type Service struct {
	docs     tools.Files
	web      *tools.WebAccess
	db       *sql.DB
	provider provider
	maxCalls int
	maxRead  int // bytes that the tools return in one run
	modelKey [32]byte
	// The folder for new attachments, or empty for one beside each note.
	attachments string
	// How long a picture, an image comment or emoji may take. A chat run streams
	// its answer and has its own, longer limit.
	requestTimeout time.Duration
	// How long the browser may take to look at a canvas. The first time, it also
	// loads the code for it.
	answerTimeout time.Duration
	// How long the owner may take to allow a call to an MCP server.
	ownerTimeout time.Duration
	servers      []mcpclient.Server
	tasks        taskBook
	talked       bell // when the list of chats changed
	// Only saving.go may use it. The rest of the package reads the vault.
	vault keeper
	// How long the browsers that follow a run may take to take its changes.
	takeTimeout time.Duration

	saving  sync.Mutex // serializes changes of the model settings
	keeping sync.Mutex // serializes who saves the changes of a run
	closing chan struct{}
	mu      sync.Mutex // guards what follows, never held during I/O
	config  Config
	windows map[string]int             // tokens that each model of the provider can read
	abouts  map[string]mcpclient.About // what the MCP servers said about themselves
	greeted time.Time                  // when they were last asked for that
	runs    map[string]*run
	active  map[*run]struct{} // includes synchronous provider requests
	closed  bool
	workers sync.WaitGroup
}

// keeper is the part of the vault that saves something.
type keeper interface {
	Apply(vault.Operation) (vault.Receipt, error)
	Replay(opID, requestHash string) (vault.Receipt, error)
}

// Settings is what the owner set up AI with. An app sees only the Config of it.
// AI stays off while a part of it is missing or out of range.
type Settings struct {
	BaseURL string
	Key     string
	KeyFile string // wins over Key
	// The most provider calls in one run, the most bytes in one answer, and the
	// most bytes that a run reads with tools.
	MaxCalls, MaxOutput, MaxRead int
	// A search endpoint, or a key for Brave without one.
	SearchURL, SearchKey string
	// The folder for new attachments, or empty for one beside each note.
	Attachments string
	// Servers are the MCP servers that the assistant can use.
	Servers []mcpclient.Server
}

func New(cfg Settings, store *vault.Store) (*Service, error) {
	p := newProvider(cfg)
	s := &Service{
		docs: store, web: tools.NewWebAccess(cfg.SearchURL, cfg.SearchKey), attachments: cfg.Attachments, db: store.DB(), provider: p, maxCalls: cfg.MaxCalls, maxRead: cfg.MaxRead, requestTimeout: 3 * time.Minute, answerTimeout: 45 * time.Second, ownerTimeout: 5 * time.Minute, servers: cfg.Servers,
		vault: store, takeTimeout: 15 * time.Second, closing: make(chan struct{}),
		runs: make(map[string]*run), active: make(map[*run]struct{}),
	}
	if u, err := url.Parse(p.endpoint); err == nil && u.Host != "" {
		s.config.Endpoint = u.Scheme + "://" + u.Host
	}
	s.config.Configured = p.endpoint != "" && p.key != "" && cfg.MaxCalls > 0 && cfg.MaxRead > 0 && p.maxOutput > 0
	for _, server := range cfg.Servers {
		s.config.Servers = append(s.config.Servers, ServerInfo{server.Name, server.Host()})
	}
	if err := openHistory(s.db); err != nil {
		return nil, err
	}
	var err error
	if s.tasks, err = openTasks(store); err != nil {
		return nil, err
	}
	if _, err := s.db.Exec(chatSchema + modelSchema + journalSchema + unsavedSchema); err != nil {
		return nil, err
	}
	if err := openMemory(s.db); err != nil {
		return nil, err
	}
	if s.config.Configured {
		s.modelKey = sha256.Sum256([]byte(p.endpoint))
		s.config.VoiceModel = voiceModels[s.config.Endpoint]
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

// Close stops all work. Resume goes on with the runs when the server starts again.
func (s *Service) Close() {
	s.mu.Lock()
	if !s.closed {
		close(s.closing)
	}
	s.closed = true
	for job := range s.active {
		job.cancel(errClosing)
	}
	s.mu.Unlock()
	s.workers.Wait()
}

// capacity is called with mu held, before admitting new work to the provider.
func (s *Service) capacity() error {
	if s.closed {
		return requestError{503, "AI is shutting down."}
	}
	if len(s.active) >= maxActive {
		return requestError{429, "Stop an active AI run before starting another."}
	}
	return nil
}

// begin admits a request that is answered directly. Unlike a run it ends with
// its client connection. The caller must call the returned function.
func (s *Service) begin(r *http.Request) (context.Context, func(), error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.capacity(); err != nil {
		return nil, nil, err
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.requestTimeout)
	job := &run{cancel: func(error) { cancel() }}
	s.active[job] = struct{}{}
	s.workers.Add(1)
	return ctx, func() {
		cancel()
		s.mu.Lock()
		delete(s.active, job)
		s.mu.Unlock()
		s.workers.Done()
	}, nil
}
