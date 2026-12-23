// Package backup checkpoints the vault without checking out or merging Git
// content in the working tree. Only vault.Store may apply incoming changes.
package backup

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"folio/internal/vault"
)

// Commit is one checkpoint in the vault's Git history.
type Commit struct {
	Hash    string `json:"hash"`
	At      string `json:"at"`
	Subject string `json:"subject"`
}

// Status is what the owner needs to know about Git checkpoints and the
// remote: what is saved, what is waiting, and what went wrong.
type Status struct {
	Mode           string   `json:"mode"`
	Branch         string   `json:"branch"`
	RemoteBranch   string   `json:"remoteBranch"`
	Busy           bool     `json:"busy"`
	Pending        bool     `json:"pending"`
	LastCheckpoint string   `json:"lastCheckpoint"`
	Head           string   `json:"head"`
	LastSuccess    string   `json:"lastSuccess"`
	Error          string   `json:"error"`
	NeedsConfirm   bool     `json:"needsConfirm"`
	Preview        []string `json:"preview"`
	Commits        []Commit `json:"commits"`
}

type Worker struct {
	store          *vault.Store
	repo           git
	state          string
	idle, interval time.Duration
	remote         remote
	changes        <-chan struct{}
	unsubscribe    func()
	stop           context.Context
	cancel         context.CancelFunc
	serial         chan struct{}
	mu             sync.Mutex
	status         Status
	// Access below is serialized by serial, not mu.
	cached      map[string]cachedFile
	approval    string
	checkedHead string
	previewKey  string
}

// A first upload with many attachments can take most of this on a slow line.
// Checkpoints wait for a running sync, so it still needs an end.
const syncLimit = time.Hour

// Give up on a transfer sooner when nothing at all moves for this long.
const stallLimit = 2 * time.Minute

func duration(name string, fallback time.Duration) (time.Duration, error) {
	if s := os.Getenv(name); s != "" {
		d, err := time.ParseDuration(s)
		if err != nil || d <= 0 {
			return 0, fmt.Errorf("%s must be a positive duration", name)
		}
		return d, nil
	}
	return fallback, nil
}

func New(dataDir string, s *vault.Store) (*Worker, error) {
	dir, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, err
	}
	idle, err := duration("GIT_IDLE", 2*time.Minute)
	if err != nil {
		return nil, err
	}
	interval, err := duration("GIT_INTERVAL", 15*time.Minute)
	if err != nil {
		return nil, err
	}
	mode := os.Getenv("GIT_MODE")
	if mode == "" {
		mode = "local"
	}
	w := &Worker{store: s, repo: git{dir: filepath.Join(dir, "vault")}, state: filepath.Join(dir, "state"), idle: idle, interval: interval,
		remote: remote{mode: mode, url: os.Getenv("GIT_URL"), branch: os.Getenv("GIT_BRANCH"), pin: os.Getenv("GIT_PIN"), user: os.Getenv("GIT_USERNAME"), token: os.Getenv("GIT_TOKEN"), tokenFile: os.Getenv("GIT_TOKEN_FILE"), caFile: os.Getenv("GIT_CA_FILE"), stall: stallLimit},
		serial: make(chan struct{}, 1), status: Status{Mode: mode, Pending: true, Commits: []Commit{}, Preview: []string{}}}
	w.stop, w.cancel = context.WithCancel(context.Background())
	w.changes, w.unsubscribe = s.Subscribe()
	return w, nil
}

func (w *Worker) Status() Status {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.status // published slices are immutable
}

// Run groups a stream of changes, with a hard upper bound even when the
// writer never pauses. Quiet remotes are also polled to import or retry.
func (w *Worker) Run(ctx context.Context) {
	// Sync outlives its caller, so shutdown has to reach it through stop.
	context.AfterFunc(ctx, w.cancel)
	timer := time.NewTimer(0)
	defer timer.Stop()
	var first time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-w.stop.Done():
			return
		case _, ok := <-w.changes:
			if !ok {
				return
			}
			now := time.Now()
			if first.IsZero() {
				first = now
			}
			w.changed()
			timer.Reset(min(w.idle, time.Until(first.Add(w.interval))))
		case <-timer.C:
			first = time.Time{}
			err := w.Sync(ctx, false)
			if err != nil || w.remote.mode != "local" {
				timer.Reset(w.interval)
			}
		}
	}
}

// changed notes that the vault is ahead of the last checkpoint.
func (w *Worker) changed() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.status.Pending = true
}

func (w *Worker) Close() error {
	w.cancel()
	w.unsubscribe()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	select {
	case w.serial <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-w.serial }()
	return w.sync(ctx, false)
}

// Sync waits for its turn only as long as the caller does. Once started it
// continues without the caller: a proxy or client that gives up waiting would
// otherwise cut off a large upload, which then starts from scratch.
func (w *Worker) Sync(ctx context.Context, confirm bool) error {
	select {
	case w.serial <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	case <-w.stop.Done():
		return w.stop.Err()
	}
	defer func() { <-w.serial }()
	if w.stop.Err() != nil {
		return w.stop.Err()
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), syncLimit)
	defer cancel()
	stop := context.AfterFunc(w.stop, cancel)
	defer stop()
	return w.sync(ctx, confirm)
}

// The caller holds serial.
func (w *Worker) sync(ctx context.Context, confirm bool) (err error) {
	w.mu.Lock()
	w.status.Busy = true
	w.status.Error = ""
	previous := w.status
	w.mu.Unlock()
	defer func() {
		w.mu.Lock()
		w.status.Busy = false
		if err != nil {
			w.status.Error = err.Error()
		}
		w.mu.Unlock()
	}()
	if err = w.repo.initialize(ctx); err != nil {
		return err
	}
	local, err := w.checkpoint(ctx, "", "")
	if err != nil {
		return err
	}
	if w.remote.mode == "local" {
		return nil
	}
	r := w.remote
	if r.branch == "" {
		r.branch = local.branch
	}
	w.mu.Lock()
	w.status.RemoteBranch = r.branch
	w.mu.Unlock()
	if err = r.validate(ctx, w.repo); err != nil {
		return err
	}
	if err = w.review(ctx, local, r, confirm, previous); err != nil {
		return err
	}
	if w.approval == "" {
		return nil
	}
	if err = w.replicate(ctx, local, r); err != nil {
		return err
	}
	success := time.Now().UTC().Format(time.RFC3339)
	if _, err := w.store.DB().ExecContext(ctx, "UPDATE git_remote SET success=? WHERE target=?", success, w.approval); err != nil {
		return errState
	}
	w.mu.Lock()
	w.status.LastSuccess = success
	w.mu.Unlock()
	return nil
}

var errState = errors.New("cannot record Git settings; check state volume space and permissions")

// Bind consent to both endpoints. Never persist a URL, token or secret path.
func (w *Worker) review(ctx context.Context, local snapshot, r remote, confirm bool, before Status) error {
	target := fmt.Sprintf("%x", sha256.Sum256([]byte(r.url+"\x00"+r.pin+"\x00"+r.branch+"\x00"+local.branch)))
	if w.approval == target {
		return nil
	}
	w.approval = ""
	db := w.store.DB()
	if _, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS git_remote(target TEXT PRIMARY KEY,success TEXT NOT NULL)`); err != nil {
		return errState
	}
	var approved bool
	var success string
	if err := db.QueryRowContext(ctx, `SELECT count(*)>0,coalesce(max(success),'') FROM git_remote WHERE target=?`, target).Scan(&approved, &success); err != nil {
		return errState
	}
	key := target + ":" + local.head
	if !approved && confirm && before.NeedsConfirm && w.previewKey == key {
		if _, err := db.ExecContext(ctx, "INSERT INTO git_remote(target,success) VALUES(?,'')", target); err != nil {
			return errState
		}
		approved = true
	}
	var preview = []string{}
	if approved {
		w.approval = target
	} else {
		// Include deleted historical paths, not just the current tree.
		var err error
		if before.NeedsConfirm && w.previewKey == key {
			preview = before.Preview
		} else {
			preview, err = w.repo.paths(ctx, local.head, "")
			if err != nil {
				return err
			}
			w.checkedHead = local.head
			w.previewKey = key
		}
	}
	w.mu.Lock()
	w.status.LastSuccess = success
	w.status.Preview = preview
	w.status.NeedsConfirm = !approved
	w.mu.Unlock()
	return nil
}
