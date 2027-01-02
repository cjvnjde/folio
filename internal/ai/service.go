package ai

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"folio/internal/bell"
	"folio/internal/mcpclient"
	"folio/internal/pdf"
	"folio/internal/sandbox"
	"folio/internal/secrets"
	"folio/internal/sheet"
	"folio/internal/tools"
	"folio/internal/vault"
)

// How many runs and other requests may use the provider at once.
const maxActive = 16

type Service struct {
	docs                 library
	changed              func() (<-chan struct{}, func()) // vault.Store.Subscribe
	web                  *tools.WebAccess
	pdfs                 *pdf.Reader
	sheets               *sheet.Engine
	sandbox              *sandbox.Client
	db                   *sql.DB
	bifrost              *bifrostHub
	provider             provider // legacy AI_BASE_URL provider (id ""), kept directly for tests
	legacyBase           string
	legacyNormalized     string
	legacyReady          bool
	maxCalls             int
	maxOutput            int
	canManage            bool
	modelKey             [32]byte
	envProviders         []ProviderConfig
	envServers           []mcpclient.Server
	envWeb               tools.WebConfig
	localHosts           []string
	box                  *secrets.Box
	checkPassword        PasswordCheck
	indexer              *searchIndexer
	onSearchChange       func(tools.DynamicSearchConfig)
	currentDynamicSearch tools.DynamicSearchConfig
	// The folder for new attachments, or empty for one beside each note.
	attachments string
	// The size of the largest file that may be saved, in bytes.
	uploadLimit int64
	// How long a picture, a dictation, emoji or the name of a chat may take. A run
	// streams its answer and has no limit.
	requestTimeout time.Duration
	// How long the browser may take to look at a canvas. The first time, it also
	// loads the code for it.
	answerTimeout time.Duration
	// How long the owner may take to allow a call to an MCP server.
	ownerTimeout time.Duration
	servers      []mcpclient.Server
	tasks        taskBook
	talked       bell.Bell // when the list of chats changed
	// Only saving.go may use it. The rest of the package reads the vault.
	vault keeper
	// How long the browsers that follow a run may take to take its changes.
	takeTimeout time.Duration
	// Sends the owner a notice, or is nil. A page may take so long to tell that the owner
	// sees it there: notices.go.
	send        func(context.Context, Notice)
	seenTimeout time.Duration
	// How long to wait before Folio asks the provider again after an error.
	pause time.Duration
	// How long a short text waits for the call that can follow it. See longRemark.
	remark time.Duration
	// How long a chat goes on as it was sent. See warmTime.
	warm    time.Duration
	market  market
	callLog *callLogger

	saving    sync.Mutex // serializes changes of the model settings
	keeping   sync.Mutex // serializes who saves the changes of a run
	closing   chan struct{}
	mu        sync.Mutex // guards what follows, never held during I/O
	config    Config
	providers map[string]*activeProvider // active providers by ID
	inactive  []inactiveProvider         // those that are turned off
	catalog   map[string]AvailableModel  // the models of the provider, by ID
	listed    time.Time                  // when it told them
	asked     time.Time                  // when an answer last asked for them
	listing   chan struct{}              // closes when they are there, while Folio asks for them
	abouts    map[string]mcpclient.About // what the MCP servers said about themselves
	greeted   time.Time                  // when they were last asked for that
	runs      map[string]*run
	active    map[*run]struct{} // includes synchronous provider requests
	closed    bool
	workers   sync.WaitGroup

	thinks sync.Map // the models for suggested words that can't be told not to think
}

// library is the part of the vault that reads something, also from the trash.
type library interface {
	tools.Files
	Trashed(id string) (vault.Document, error)
}

// keeper is the part of the vault that saves something.
type keeper interface {
	Apply(vault.Operation) (vault.Receipt, error)
	Replay(opID, requestHash string) (vault.Receipt, error)
	SaveFolds(entry string, folds []vault.Fold) error
	ChangeSizes(changes []vault.KeptSize) error
	ChangeState(device string, changes []vault.StateChange, now time.Time) error
}

// Settings is what the owner set up AI with. An app sees only the Config of it.
// AI stays off while a part of it is missing or out of range.
type Settings struct {
	BaseURL string
	Key     string
	KeyFile string // wins over Key
	// Providers are additional AI providers configured via AI_PROVIDERS.
	Providers []ProviderConfig
	// LocalHosts are host:port entries allowed for Settings-configured AI providers and MCP servers.
	LocalHosts []string
	// Secrets configures encryption of Settings-stored credentials.
	Secrets secrets.Config
	// The most provider calls in one run, and the most bytes in one answer.
	MaxCalls, MaxOutput int
	// PriceList is where the public prices of models come from: marketSchema in
	// prices.go. Without it, only what the provider says has a price.
	PriceList string
	// Without a search service in it OpenRouter searches, unless its endpoint is
	// tools.NoSearch.
	Web tools.WebConfig
	// The folder for new attachments, or empty for one beside each note.
	Attachments string
	// UploadLimit is the size of the largest file that may be saved, in bytes.
	UploadLimit int64
	// Servers are the MCP servers that the assistant can use.
	Servers []mcpclient.Server
	// Sheets calculates spreadsheets.
	Sheets *sheet.Engine
	// Sandbox locates the optional scientific Python computation sidecar.
	Sandbox sandbox.Config
}

func New(cfg Settings, store *vault.Store) (*Service, error) {
	sb, err := sandbox.New(cfg.Sandbox)
	if err != nil {
		return nil, err
	}
	hub, err := newBifrostHub()
	if err != nil {
		sb.Close()
		return nil, err
	}
	p, endpoint, _ := newProtocolProviderOn(hub, ProviderProtocolAuto, cfg.BaseURL, cfg.Key, cfg.KeyFile, cfg.MaxOutput, nil)
	rawBase := ""
	if endpoint != "" {
		rawBase = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	}
	canManage := cfg.MaxCalls > 0 && cfg.MaxOutput > 0
	s := &Service{
		docs: store, changed: store.Subscribe, pdfs: cfg.Web.PDFs, sheets: cfg.Sheets, sandbox: sb, attachments: cfg.Attachments, uploadLimit: cfg.UploadLimit, db: store.DB(),
		bifrost: hub, provider: p, legacyBase: rawBase, legacyNormalized: endpoint, legacyReady: endpoint != "" && readKey(cfg.Key, cfg.KeyFile) != "",
		maxCalls: cfg.MaxCalls, maxOutput: cfg.MaxOutput, canManage: canManage,
		envProviders: slices.Clone(cfg.Providers), envServers: slices.Clone(cfg.Servers), envWeb: cfg.Web, localHosts: slices.Clone(cfg.LocalHosts),
		indexer:        newSearchIndexer(),
		requestTimeout: 3 * time.Minute, answerTimeout: 45 * time.Second, ownerTimeout: 5 * time.Minute,
		vault: store, takeTimeout: 15 * time.Second, seenTimeout: 5 * time.Second, pause: 2 * time.Second, remark: remarkTime, warm: warmTime, market: market{url: cfg.PriceList}, callLog: newCallLogger(store.DB()), closing: make(chan struct{}),
		runs: make(map[string]*run), active: make(map[*run]struct{}), providers: make(map[string]*activeProvider),
	}
	s.web = webOf(cfg, s.hasActiveNativeSearch)
	if err := openHistory(s.db); err != nil {
		return nil, err
	}
	if s.tasks, err = openTasks(store); err != nil {
		return nil, err
	}
	if _, err := s.db.Exec(chatSchema + iconSchema + modelSchema + journalSchema + attemptSchema + seenSchema + unsavedSchema + nextSchema + marketSchema); err != nil {
		return nil, err
	}
	// The request whose answer a run follows, or nothing for the first message of a chat.
	if _, err := ensureColumn(s.db, "ai_runs", "parent", `TEXT`); err != nil {
		return nil, err
	}
	if err := openUnsaved(s.db); err != nil {
		return nil, err
	}
	if err := openEmbeddings(s.db); err != nil {
		return nil, err
	}
	if err := ensureConnectionsSchema(s.db); err != nil {
		return nil, err
	}
	if err := ensureSearchSettingsSchema(s.db); err != nil {
		return nil, err
	}
	if err := openMemory(s.db); err != nil {
		return nil, err
	}
	if err := openCallLogs(s.db); err != nil {
		return nil, err
	}
	var logCalls bool
	if err := s.db.QueryRow(`SELECT log_calls FROM ai_personal`).Scan(&logCalls); err == nil {
		s.callLog.setEnabled(logCalls)
	}
	s.attachProviderLogger(s.provider, "default")
	if err := s.loadMarket(); err != nil {
		return nil, err
	}
	if s.box, err = secrets.Open(cfg.Secrets); err != nil {
		return nil, err
	}
	if s.legacyBase != "" {
		s.modelKey = sha256.Sum256([]byte(s.legacyBase))
	}
	if err := s.reloadConnections(); err != nil {
		return nil, err
	}
	if err := s.loadModels(); err != nil {
		return nil, err
	}
	if err := s.loadSearchSettings(); err != nil {
		return nil, err
	}
	return s, nil
}

// webOf is the access to the web. A provider with a web search of its own searches when
// neither the server environment nor Settings → AI → Search names a service.
func webOf(cfg Settings, searches func() bool) *tools.WebAccess {
	web := tools.NewWebAccess(cfg.Web)
	if !web.SearchEnabled() && strings.TrimSpace(cfg.Web.SearchURL) != tools.NoSearch {
		web.SearchElsewhereWhen(searches)
	}
	return web
}

// Config returns a snapshot. Published model maps and slices are never mutated.
func (s *Service) Config() Config {
	s.mu.Lock()
	cfg := s.config
	catalog := s.catalog
	if len(cfg.AllServers) > 0 && len(s.abouts) > 0 {
		servers := slices.Clone(cfg.AllServers)
		for i := range servers {
			if about, ok := s.abouts[servers[i].Name]; ok {
				servers[i].Tools = serverTools(about)
			}
		}
		cfg.AllServers = servers
	}
	s.mu.Unlock()
	if len(cfg.Models) > 0 {
		cfg.Windows = s.knownWindows(cfg.Models, catalog)
	}
	return cfg
}

// knownWindows maps each enabled chat model to its context window from
// in-memory provider catalog or market metadata without making network requests.
func (s *Service) knownWindows(enabled map[string][]string, catalog map[string]AvailableModel) map[string]ModelWindow {
	s.market.mu.Lock()
	market := s.market.models
	s.market.mu.Unlock()
	var windows map[string]ModelWindow
	for id := range enabled {
		win := catalog[id].Window
		if win <= 0 {
			for _, name := range otherNames(id) {
				if m, ok := market[name]; ok && m.Window > 0 {
					win = m.Window
					break
				}
			}
		}
		if win > 0 {
			if windows == nil {
				windows = make(map[string]ModelWindow, len(enabled))
			}
			windows[id] = ModelWindow{Size: win, Room: room(win)}
		}
	}
	return windows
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
	s.bifrost.Close()
	s.sandbox.Close()
}

// aside does something that no request has to wait for, until the service closes. It is
// called with mu held, before that.
func (s *Service) aside(what string, do func(context.Context)) {
	ctx, stop := context.WithCancel(context.Background())
	s.workers.Go(func() {
		defer survive(what, func() {})
		defer stop()
		do(ctx)
	})
	go func() {
		select {
		case <-s.closing:
			stop()
		case <-ctx.Done():
		}
	}()
}

// capacity is called with mu held, before admitting new work to the provider.
func (s *Service) capacity() error {
	if s.closed {
		return requestError{503, "AI is shutting down."}
	}
	working := 0
	for r := range s.active {
		if !r.waitsForOwner() {
			working++
		}
	}
	if working >= maxActive {
		return errBusy
	}
	return nil
}

// begin admits a request that is answered directly. Unlike a run it ends with
// its client connection. The caller must call the returned function.
func (s *Service) begin(r *http.Request) (context.Context, func(), error) {
	return s.admit(r, s.requestTimeout)
}

// beginLong admits a long-running synchronous request (such as manual compaction
// or chat handoff) without the short requestTimeout, ending on client disconnect
// or server shutdown.
func (s *Service) beginLong(r *http.Request) (context.Context, func(), error) {
	return s.admit(r, 0)
}

func (s *Service) admit(r *http.Request, timeout time.Duration) (context.Context, func(), error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.capacity(); err != nil {
		return nil, nil, err
	}
	var ctx context.Context
	var cancel context.CancelFunc
	if timeout > 0 {
		ctx, cancel = context.WithTimeout(r.Context(), timeout)
	} else {
		ctx, cancel = context.WithCancel(r.Context())
	}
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
