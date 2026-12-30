// Package backup checkpoints the vault without checking out or merging Git
// content in the working tree. Only vault.Store may apply incoming changes.
//
//   - worker.go decides when to checkpoint and sync, and keeps the status
//   - checkpoint.go reads the vault for a commit, names.go says which files it may
//     have, and commit.go writes it and moves the branch
//   - pack.go keeps the repository small
//   - remote.go exchanges commits with the remote
//   - proposal.go reads what the remote changed, plan.go decides what that
//     means for the vault, and import.go applies it
//   - git.go runs the git command, and wire.go is what the owner sees
package backup

import (
	"cmp"
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"folio/internal/vault"
)

// Config is how the owner set up checkpoints and the remote: docs/maintain/git.md
// describes each setting. What it says about the remote is checked when the
// remote is used, so a mistake there never keeps the workspace from starting.
type Config struct {
	// A checkpoint follows the last change after Idle, two minutes unless set,
	// and the first one after Interval, fifteen minutes unless set.
	Idle, Interval time.Duration
	Mode           Mode // ModeLocal unless set
	URL            string
	Branch         string // the vault's own branch unless set
	// Token and the content of TokenFile, which wins, are secrets.
	Username, Token, TokenFile string
	// Pin and CAFile narrow down which certificates of the host are accepted.
	Pin, CAFile string
}

type Worker struct {
	store       *vault.Store
	repo        git
	state       string
	remote      remote
	changes     <-chan struct{}
	unsubscribe func()
	stop        context.Context
	cancel      context.CancelFunc
	serial      chan struct{}
	mu          sync.Mutex
	status      Status
	// Access below is serialized by serial, not mu.
	cached      map[string]cachedFile
	approval    string
	checkedHead string
	previewKey  string
	nextPack    time.Time // after a failure
}

// A first upload with many attachments can take most of this on a slow line.
// Checkpoints wait for a running sync, so it still needs an end.
const syncLimit = time.Hour

// Give up on a transfer sooner when nothing at all moves for this long.
const stallLimit = 2 * time.Minute

// New prepares checkpoints of the vault in a data folder. They start with Run.
func New(dataDir string, s *vault.Store, cfg Config) (*Worker, error) {
	dir, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, err
	}
	cfg.Idle = cmp.Or(cfg.Idle, 2*time.Minute)
	cfg.Interval = cmp.Or(cfg.Interval, 15*time.Minute)
	cfg.Mode = cmp.Or(cfg.Mode, ModeLocal)
	w := &Worker{
		store: s, repo: git{dir: filepath.Join(dir, "vault")}, state: filepath.Join(dir, "state"),
		remote: remote{cfg, stallLimit},
		serial: make(chan struct{}, 1), status: Status{Mode: cfg.Mode, Pending: true, Commits: []Commit{}, Preview: []string{}, LeftOut: []string{}},
	}
	w.stop, w.cancel = context.WithCancel(context.Background())
	w.changes, w.unsubscribe = s.Subscribe()
	w.clearLeftovers()
	return w, nil
}

// clearLeftovers removes the temporary folders of a sync that did not end, for
// example because the process was killed. One of them can hold a gigabyte of
// files from the other side.
func (w *Worker) clearLeftovers() {
	old, _ := os.ReadDir(w.state)
	for _, entry := range old {
		if name := entry.Name(); strings.HasPrefix(name, "git-peer-") || strings.HasPrefix(name, "git-index-") {
			os.RemoveAll(filepath.Join(w.state, name))
		}
	}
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
	stop := context.AfterFunc(ctx, w.cancel)
	defer stop()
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
			timer.Reset(min(w.remote.Idle, time.Until(first.Add(w.remote.Interval))))
		case <-timer.C:
			first = time.Time{}
			err := w.Sync(ctx, false)
			w.tidy()
			if err != nil || w.remote.Mode != ModeLocal {
				timer.Reset(w.remote.Interval)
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
	previous := w.status
	w.mu.Unlock()
	defer func() { w.finish(err) }()
	if err = w.repo.initialize(ctx); err != nil {
		return err
	}
	local, err := w.checkpoint(ctx, "", "")
	if err != nil {
		return err
	}
	if w.remote.Mode == ModeLocal {
		return nil
	}
	r := w.remote
	if r.Branch == "" {
		r.Branch = local.branch
	}
	w.mu.Lock()
	w.status.RemoteBranch = r.Branch
	w.mu.Unlock()
	if err = r.validate(ctx, w.repo); err != nil {
		return err
	}
	w.mu.Lock()
	w.status.Remote = r.URL // without secrets, or it would not be valid
	w.mu.Unlock()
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

// finish keeps an error until a sync works again. The log gets each one once,
// and not every fifteen minutes.
func (w *Worker) finish(err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.status.Busy = false
	before := w.status.Error
	if err == nil {
		w.status.Error, w.status.ErrorSince = "", ""
		if before != "" {
			log.Print("git: works again")
		}
		return
	}
	// Shutdown cuts a sync off, which says nothing about Git.
	if w.stop.Err() != nil || err.Error() == before {
		return
	}
	w.status.Error = err.Error()
	if before == "" {
		w.status.ErrorSince = time.Now().UTC().Format(time.RFC3339)
	}
	log.Print("git: ", err)
}

var errState = errors.New("cannot record Git settings; check state volume space and permissions")

// Bind consent to both endpoints. Never persist a URL, token or secret path.
func (w *Worker) review(ctx context.Context, local snapshot, r remote, confirm bool, before Status) error {
	target := digest(r.URL, r.Pin, r.Branch, local.branch)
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
