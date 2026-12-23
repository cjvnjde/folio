package vault

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"folio/internal/links"
	"folio/internal/merge"
	"github.com/fsnotify/fsnotify"
	_ "github.com/mattn/go-sqlite3"
)

const noteLimit = 4 << 20

// item is an immutable, published head. Bytes live in the vault and the
// recovery object store, not in SQLite. Keep separate clocks for fields that
// can change independently (notably renaming versus moving a note).
type item struct {
	Entry
	BranchFrom                          int64  `json:",omitzero"`
	Text                                string `json:"-"`
	Name, Parent                        string
	NameAt, ParentAt, LifeAt, ContentAt merge.Stamp
	UpdatedAt                           time.Time
	State                               json.RawMessage        `json:",omitempty"`
	Threads                             []Thread               `json:",omitempty"`
	ThreadClocks                        map[string]threadClock `json:",omitempty"`
}

type Store struct {
	blocked     map[string]bool // keys of paths with something on disk that Folio doesn't track
	ignoreCase  bool
	lock        *os.File
	mu          sync.RWMutex
	db          *sql.DB
	root, blobs *os.Root
	items       map[string]*item
	cursor      int64
	purgeCursor int64
	index       *links.Index
	filters     map[string]*pairFilter
	paths       map[string]string
	refs        map[string][]links.Reference
	inbound     map[string]map[string]bool
	tags        map[string][]links.Tag
	pending     *batch
	subscribers map[chan struct{}]struct{}
	watcher     *fsnotify.Watcher
	observed    map[string]diskFile
	stop, done  chan struct{}
}

// Operations point at the primary revision of a batch. Its cursor comes last,
// after all implicit changes; a crash cannot commit only part of a batch.
const schema = `
CREATE TABLE IF NOT EXISTS vault_schema(version INTEGER PRIMARY KEY);
INSERT OR IGNORE INTO vault_schema VALUES(1);
CREATE TABLE IF NOT EXISTS vault_journal(singleton INTEGER PRIMARY KEY CHECK(singleton=1), payload BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS vault_revisions(
 cursor INTEGER PRIMARY KEY, id TEXT NOT NULL, revision INTEGER NOT NULL,
 op_id TEXT NOT NULL, head BLOB NOT NULL, actor TEXT NOT NULL, source TEXT NOT NULL,
 edited TEXT NOT NULL, summary TEXT NOT NULL, alternative TEXT NOT NULL,
 UNIQUE(id, revision));
CREATE TABLE IF NOT EXISTS vault_operations(
 op_id TEXT PRIMARY KEY, digest TEXT NOT NULL, cursor INTEGER NOT NULL REFERENCES vault_revisions(cursor),
 received TEXT NOT NULL, request BLOB NOT NULL, submitted TEXT NOT NULL, base TEXT NOT NULL,
 submitted_path TEXT NOT NULL, device TEXT NOT NULL, estimated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS submitted_paths ON vault_operations(device,submitted_path,cursor);
CREATE TABLE IF NOT EXISTS vault_upload_aliases(
 device TEXT NOT NULL, provisional TEXT NOT NULL, canonical TEXT NOT NULL,
 PRIMARY KEY(device,provisional));
CREATE TABLE IF NOT EXISTS vault_paths(
 id TEXT NOT NULL, cursor INTEGER NOT NULL, path TEXT NOT NULL, PRIMARY KEY(id,cursor));
CREATE INDEX IF NOT EXISTS path_changes ON vault_paths(cursor);
CREATE INDEX IF NOT EXISTS operation_cursor ON vault_operations(cursor);
CREATE TABLE IF NOT EXISTS vault_purged(id TEXT PRIMARY KEY, cursor INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS purge_cursor ON vault_purged(cursor);
CREATE TABLE IF NOT EXISTS vault_retired_ops(op_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS vault_gc(hash TEXT PRIMARY KEY NOT NULL CHECK(hash<>''));
CREATE TABLE IF NOT EXISTS vault_retention(id TEXT PRIMARY KEY, deadline INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS vault_schedule(singleton INTEGER PRIMARY KEY CHECK(singleton=1), next_sweep INTEGER NOT NULL);
`

func Open(dataDir string) (_ *Store, err error) {
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, err
	}
	s := &Store{items: make(map[string]*item), subscribers: make(map[chan struct{}]struct{}), stop: make(chan struct{}), done: make(chan struct{})}
	defer func() {
		if err != nil {
			s.release()
		}
	}()
	if err = os.MkdirAll(abs, 0700); err != nil {
		return nil, err
	}
	data, err := os.OpenRoot(abs)
	if err != nil {
		return nil, err
	}
	defer data.Close()
	for _, dir := range []string{"state", "vault", "recovery", "recovery/blobs"} {
		if err = ensureDir(data, dir); err != nil {
			return nil, err
		}
	}
	if s.lock, err = lockVolume(data, lockWait); err != nil {
		return nil, err
	}
	if s.root, err = os.OpenRoot(filepath.Join(abs, "vault")); err != nil {
		return nil, err
	}
	if s.blobs, err = os.OpenRoot(filepath.Join(abs, "recovery/blobs")); err != nil {
		return nil, err
	}
	for _, dir := range []string{".workspace", ".workspace/threads"} {
		if err = ensureDir(s.root, dir); err != nil {
			return nil, err
		}
	}
	s.ignoreCase = ignoresCase(s.root)
	u := url.URL{Scheme: "file", Path: filepath.Join(abs, "state", "app.sqlite"), RawQuery: "_busy_timeout=5000&_foreign_keys=on&_journal_mode=WAL&_synchronous=FULL"}
	if s.db, err = sql.Open("sqlite3", u.String()); err != nil {
		return nil, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(schema); err != nil {
		return nil, err
	}
	if err = initRetention(tx); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if err = s.load(); err != nil {
		return nil, err
	}
	if err = s.collectBlobs(); err != nil {
		return nil, err
	}
	// An unavailable OS watcher degrades to periodic hash reconciliation.
	s.watcher, _ = fsnotify.NewWatcher()
	if err = s.reconcile(true); err != nil {
		return nil, err
	}
	// A volume may have all operational state but be missing the portable
	// sidecars. Recreate absent files without touching existing comments.
	if _, e := inspect(s.root, manifestFile); errors.Is(e, os.ErrNotExist) {
		if err = s.writeManifest(s.items); err != nil {
			return nil, err
		}
	} else if e != nil {
		return nil, e
	}
	for _, h := range s.items {
		if h.Deleted || len(h.Threads) == 0 {
			continue
		}
		if _, e := inspect(s.root, threadFile(h.ID)); errors.Is(e, os.ErrNotExist) {
			if err = s.writeThreads(h); err != nil {
				return nil, err
			}
		} else if e != nil {
			return nil, e
		}
	}
	go s.watch()
	return s, nil
}

func (s *Store) load() error {
	if err := s.db.QueryRow(`SELECT coalesce(max(cursor),0) FROM vault_purged`).Scan(&s.purgeCursor); err != nil {
		return err
	}
	s.cursor = s.purgeCursor
	rows, err := s.db.Query(`SELECT cursor,head FROM vault_revisions WHERE cursor IN (SELECT max(cursor) FROM vault_revisions GROUP BY id)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var buf []byte
		var c int64
		if err := rows.Scan(&c, &buf); err != nil {
			return err
		}
		var h item
		if err := json.Unmarshal(buf, &h); err != nil {
			return err
		}
		if err = s.hydrate(&h); err != nil {
			return err
		}
		s.items[h.ID] = &h
		s.cursor = max(c, s.cursor)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	s.reindex()
	var payload []byte
	err = s.db.QueryRow(`SELECT payload FROM vault_journal`).Scan(&payload)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var b batch
	if err = json.Unmarshal(payload, &b); err != nil {
		return err
	}
	for _, change := range b.Changes {
		if err = s.hydrate(change.Head); err != nil {
			return err
		}
	}
	s.pending = &b
	return s.finish()
}

func (s *Store) hydrate(h *item) error {
	if h.Kind != KindNote {
		return nil
	}
	b, err := s.blobs.ReadFile(h.Hash)
	if err != nil {
		return fmt.Errorf("read recovery object: %w", err)
	}
	h.Text = string(b)
	return nil
}
func (s *Store) DB() *sql.DB { return s.db }
func (s *Store) Locked(fn func() error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.finish(); err != nil {
		return err
	}
	if err := s.reconcile(false); err != nil {
		return err
	}
	return fn()
}
func (s *Store) Close() error {
	close(s.stop)
	<-s.done
	s.mu.Lock()
	defer s.mu.Unlock()
	return errors.Join(s.finish(), s.release())
}
func (s *Store) release() error {
	var err error
	for _, r := range []*os.Root{s.root, s.blobs} {
		if r != nil {
			err = errors.Join(err, r.Close())
		}
	}
	if s.watcher != nil {
		err = errors.Join(err, s.watcher.Close())
	}
	if s.db != nil {
		err = errors.Join(err, s.db.Close())
	}
	if s.lock != nil {
		err = errors.Join(err, s.lock.Close())
	}
	return err
}
func (s *Store) Subscribe() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	s.mu.Lock()
	s.subscribers[ch] = struct{}{}
	s.mu.Unlock()
	return ch, func() { s.mu.Lock(); delete(s.subscribers, ch); s.mu.Unlock() }
}
func (s *Store) Tree() ([]Entry, int64) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Entry, 0, len(s.items))
	for _, h := range s.items {
		out = append(out, h.Entry)
	}
	sortEntries(out)
	return out, s.cursor
}

// Lookup returns only catalog metadata, including tombstones, without opening
// an attachment or copying note contents and discussions.
func (s *Store) Lookup(id string) (Entry, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.items[id]
	if h == nil {
		return Entry{}, false
	}
	return h.Entry, true
}

func (s *Store) Read(id string) (Document, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.items[id]
	if h == nil || h.Deleted {
		return Document{}, ErrNotFound
	}
	threads := make([]Thread, len(h.Threads))
	copy(threads, h.Threads)
	for i := range threads {
		threads[i].Messages = slices.Clone(threads[i].Messages)
	}
	return Document{h.Entry, h.Text, threads}, nil
}
func (s *Store) Asset(id string) (*os.File, Entry, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	h := s.items[id]
	if h == nil || h.Deleted || h.Kind != KindAsset {
		return nil, Entry{}, ErrNotFound
	}
	// Use the matching immutable snapshot even if a terminal editor is
	// concurrently replacing the working file, or a journal awaits recovery.
	f, err := s.blobs.Open(h.Hash)
	return f, h.Entry, err
}

const revCols = `cursor,op_id,head,summary`

type scanner interface{ Scan(...any) error }

// receipt reads a revision as a receipt, without the text of the note.
func receipt(row scanner) (Receipt, error) {
	var r Receipt
	var buf []byte
	if err := row.Scan(&r.Cursor, &r.OpID, &buf, &r.Merge); err != nil {
		return Receipt{}, err
	}
	var h item
	if err := json.Unmarshal(buf, &h); err != nil {
		return Receipt{}, err
	}
	r.Entry = h.Entry
	return r, nil
}

// Changes pages through the feed after a cursor. A client that keeps a copy of
// a note compares its hash and reads the note again.
func (s *Store) Changes(after int64, limit int) ([]Receipt, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if after < s.purgeCursor || after > s.cursor {
		return nil, ErrRefresh
	}
	if limit <= 0 {
		limit = 100
	}
	rows, err := s.db.Query(`SELECT `+revCols+` FROM vault_revisions WHERE cursor>? ORDER BY cursor LIMIT ?`, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Receipt{}
	for rows.Next() {
		r, err := receipt(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}
func (s *Store) History(id string) ([]Revision, error) {
	return s.history(id, 0, -1)
}

// HistoryPage returns a descending page, exclusive of before. A byte bound
// may end a page before limit; continue with the last revision until empty.
func (s *Store) HistoryPage(id string, before int64, limit int) ([]Revision, error) {
	if limit <= 0 || limit > 100 {
		limit = 100
	}
	return s.history(id, before, limit)
}

func (s *Store) history(id string, before int64, limit int) ([]Revision, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.items[id] == nil {
		return nil, ErrNotFound
	}
	if before == 0 {
		before = s.items[id].Revision + 1
	}
	rows, err := s.db.Query(`SELECT head,edited,actor,source,summary,alternative FROM vault_revisions WHERE id=? AND revision<? ORDER BY revision DESC LIMIT ?`, id, before, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Revision{}
	size := int64(0)
	for rows.Next() {
		var h item
		var buf []byte
		var r Revision
		var at, alt string
		if err = rows.Scan(&buf, &at, &r.Actor, &r.Source, &r.Merge, &alt); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(buf, &h); err != nil {
			return nil, err
		}
		if r.At, err = time.Parse(time.RFC3339Nano, at); err != nil {
			return nil, err
		}
		if err = s.hydrate(&h); err != nil {
			return nil, err
		}
		r.Entry = h.Entry
		r.BranchFrom = h.BranchFrom
		r.Text = h.Text
		bytes := int64(len(r.Text))
		if h.Kind == KindNote && alt != "" {
			b, err := s.blobs.ReadFile(alt)
			if err != nil {
				return nil, err
			}
			r.Alternative = new(string(b))
			bytes += int64(len(b))
		}
		if limit > 0 {
			if size+bytes > 16<<20 {
				break
			}
			size += bytes
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Replay lets adapters check an authenticated idempotency key before rereading
// a base revision that may have advanced since the first request.
func (s *Store) Replay(opID, argsHash string) (Receipt, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.replay(opID, argsHash)
}
func (s *Store) replay(opID, digest string) (Receipt, error) {
	var stored string
	var c int64
	err := s.db.QueryRow(`SELECT digest,cursor FROM vault_operations WHERE op_id=?1
 		UNION ALL SELECT '',0 FROM vault_retired_ops WHERE op_id=?1`, opID).Scan(&stored, &c)
	if errors.Is(err, sql.ErrNoRows) {
		return Receipt{}, ErrNotFound
	}
	if err != nil {
		return Receipt{}, err
	}
	if c == 0 {
		return Receipt{}, ErrStale
	}
	if stored != digest {
		return Receipt{}, errReuse
	}
	r, err := receipt(s.db.QueryRow(`SELECT `+revCols+` FROM vault_revisions WHERE cursor=?`, c))
	if err != nil {
		return Receipt{}, err
	}
	h := item{Entry: r.Entry}
	if err = s.hydrate(&h); err != nil {
		return Receipt{}, err
	}
	r.Text = h.Text
	return r, nil
}
func newID() string        { var id [16]byte; rand.Read(id[:]); return hex.EncodeToString(id[:]) }
func hash(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
