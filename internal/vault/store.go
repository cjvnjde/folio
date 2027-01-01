// Package vault keeps notes, folders and attachments as plain files, with their
// history, comments and links. Only this package writes to the vault folder.
//
// A change goes through these steps:
//
//   - Apply (apply.go) recognizes operations that are sent again and first takes
//     over what changed in the files (reconcile.go, scan.go, watch.go).
//   - mutate (mutation.go) has one method for each kind of operation. They
//     change copies of the heads: content.go merges text, threads.go comments,
//     tree.go names and folders. base.go finds what the client had seen.
//   - publish (publish.go) adds what follows from the change, such as final paths
//     (layout.go), links in other notes (relink.go) and the sizes of the pictures
//     there (sizes.go), and makes one batch of it.
//   - commit (journal.go) writes the batch to the journal, then the files (disk.go),
//     then the history. After a crash the next start finishes it.
//
// Reading is in read.go, history.go, index.go and search.go. The types that
// other packages, the browser and MCP clients see are in types.go. What a new
// version does to the data of an earlier one is in upgrade.go. What is collapsed
// in the notes is no part of the files: folds.go.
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
	"sync"
	"time"

	"folio/internal/bell"
	"folio/internal/merge"
	"folio/internal/picture"
	"github.com/fsnotify/fsnotify"
	_ "github.com/mattn/go-sqlite3"
)

// item is an immutable, published head. Bytes live in the vault and the
// recovery object store, not in SQLite. Keep separate clocks for fields that
// can change independently (notably renaming versus moving a note).
type item struct {
	Entry
	BranchFrom                          int64  `json:",omitzero"`
	Unused                              bool   `json:",omitzero"` // in the trash because nothing mentioned it (unused.go)
	Text                                string `json:"-"`
	Name, Parent                        string
	NameAt, ParentAt, LifeAt, ContentAt merge.Stamp
	UpdatedAt                           time.Time
	State                               json.RawMessage        `json:",omitempty"` // only in the last revision
	Threads                             []Thread               `json:",omitempty"`
	ThreadClocks                        map[string]threadClock `json:",omitempty"`
}

// UnmarshalJSON fills in the dates that Folio didn't store at first. The stamps
// had them all along, only that a corrected link counted as an edit.
func (h *item) UnmarshalJSON(data []byte) error {
	type stored item
	if err := json.Unmarshal(data, (*stored)(h)); err != nil {
		return err
	}
	h.fillDates(h.ContentAt, h.LifeAt)
	return nil
}

// fillDates takes dates that are missing from the stamps of the content and of the trash.
func (e *Entry) fillDates(content, life merge.Stamp) {
	if e.EditedAt.IsZero() {
		e.EditedAt = content.At
	}
	if e.Deleted && e.DeletedAt.IsZero() {
		e.DeletedAt = life.At
	}
}

// Store is an open vault. Many can read it at the same time, and one change
// happens after another.
type Store struct {
	lock        *os.File // held while the vault is open; see lockVolume
	db          *sql.DB
	root, blobs *os.Root // the files of the vault, and earlier content by hash
	ignoreCase  bool     // whether Plan.md and plan.md are one file on this disk

	mu          sync.RWMutex // guards everything below
	items       map[string]*item
	cursor      int64
	purgeCursor int64
	index       index
	pending     *batch              // journaled, but not finished yet
	observed    map[string]diskFile // by path, from the last scan
	blocked     map[string]bool     // keys of paths with something on disk that Folio doesn't track
	noText      map[string]bool     // paths of notes that aren't valid text now
	unread      map[string]bool     // paths of entries whose files the last scan could not read
	left        map[string]string   // by key, the paths of folders that Folio could not remove: see left.go
	stays       map[string]bool     // the keys of those that the last scan found as Folio left them
	allRead     bool                // whether the last scan could read every file
	subscribers map[chan struct{}]struct{}
	sized       bell.Bell // for the devices, see WatchSizes
	folded      bell.Bell // for the devices, see WatchFolds
	stated      bell.Bell // for the devices, see WatchState

	pdfExtract     PDFExtractor           // extracts title and per-page text from PDF bytes
	docExtract     DocumentExtractor      // extracts title and per-section text from other documents
	isDocument     func(path string) bool // whether docExtract can read such a file
	pdfMu          sync.RWMutex           // guards pdfCache
	pdfCache       map[string]*indexedPDF // by content hash
	pdfIndexed     bell.Bell              // notified when PDF or document text extraction caches an entry
	semanticSearch SemanticSearcher       // optional semantic searcher registered by serve.go

	watcher    *fsnotify.Watcher
	stop, done chan struct{}
}

// Operations point at the primary revision of a batch. Its cursor comes last,
// after all implicit changes; a crash cannot commit only part of a batch.
const schema = `
CREATE TABLE IF NOT EXISTS vault_schema(version INTEGER PRIMARY KEY);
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
CREATE INDEX IF NOT EXISTS device_operations ON vault_operations(device,cursor,submitted_path);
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
CREATE TABLE IF NOT EXISTS vault_leftovers(path TEXT PRIMARY KEY NOT NULL);
` + sizesSchema + foldSchema + stateSchema + pdfSchema

// Open opens the vault in a data folder, or makes one. It finishes a change that
// was interrupted and takes over what happened to the files meanwhile.
func Open(dataDir string) (_ *Store, err error) {
	dir, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, err
	}
	s := &Store{items: make(map[string]*item), left: make(map[string]string), subscribers: make(map[chan struct{}]struct{}), pdfCache: make(map[string]*indexedPDF), stop: make(chan struct{}), done: make(chan struct{})}
	defer func() {
		if err != nil {
			s.release()
		}
	}()
	if err = s.openFolders(dir); err != nil {
		return nil, err
	}
	if err = s.openDatabase(filepath.Join(dir, "state", "app.sqlite")); err != nil {
		return nil, err
	}
	if err = s.load(); err != nil {
		return nil, err
	}
	if err = s.collectBlobs(); err != nil {
		return nil, err
	}
	// Without a watcher of the system, only the periodic scan finds changes.
	s.watcher, _ = fsnotify.NewWatcher()
	if err = s.reconcile(true); err != nil {
		return nil, err
	}
	if err = s.restoreSidecars(); err != nil {
		return nil, err
	}
	go s.watch()
	return s, nil
}

func (s *Store) openFolders(dir string) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	data, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer data.Close()
	for _, dir := range []string{"state", "vault", "recovery", "recovery/blobs"} {
		if err = ensureDir(data, dir); err != nil {
			return err
		}
	}
	if s.lock, err = lockVolume(data, lockWait); err != nil {
		return err
	}
	if s.root, err = os.OpenRoot(filepath.Join(dir, "vault")); err != nil {
		return err
	}
	if s.blobs, err = os.OpenRoot(filepath.Join(dir, "recovery/blobs")); err != nil {
		return err
	}
	for _, dir := range []string{".workspace", ".workspace/threads"} {
		if err = ensureDir(s.root, dir); err != nil {
			return err
		}
	}
	s.ignoreCase = ignoresCase(s.root)
	return nil
}

func (s *Store) openDatabase(file string) (err error) {
	u := url.URL{Scheme: "file", Path: file, RawQuery: "_busy_timeout=5000&_foreign_keys=on&_journal_mode=WAL&_synchronous=FULL"}
	if s.db, err = sql.Open("sqlite3", u.String()); err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	smaller, err := upgrade(tx)
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.shrink(smaller)
	return nil
}

// A volume may have all operational state but be missing the portable
// sidecars. Recreate absent files without touching existing comments.
func (s *Store) restoreSidecars() error {
	if absent, err := s.absent(ManifestFile); err != nil {
		return err
	} else if absent {
		if err = s.writeManifest(s.items); err != nil {
			return err
		}
	}
	for _, h := range s.items {
		if h.Deleted || len(h.Threads) == 0 {
			continue
		}
		if absent, err := s.absent(ThreadFile(h.ID)); err != nil {
			return err
		} else if absent {
			if err = s.writeThreads(h); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) absent(p string) (bool, error) {
	_, err := inspect(s.root, p)
	if errors.Is(err, os.ErrNotExist) {
		return true, nil
	}
	return false, err
}

// load reads the published heads, and applies the change of the journal if there
// is one.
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
	s.index = newIndex(s.items, s.index)
	if err = s.loadPDFCache(); err != nil {
		return err
	}
	if err = s.loadLeft(); err != nil {
		return err
	}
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

// measure finds out how large a picture is, unless its head says so already. A file that
// can't be read keeps its place in the vault, only without a size.
func (s *Store) measure(h *item) {
	if h.Kind != KindAsset || h.Width > 0 || !picture.Sized(h.Path) {
		return
	}
	file, err := s.blobs.Open(h.Hash)
	if err != nil {
		return
	}
	defer file.Close()
	size := picture.Size(file)
	h.Width, h.Height = size.X, size.Y
}

// hydrate adds the text of a note to its head, and the size of a picture that is older than
// the sizes.
func (s *Store) hydrate(h *item) error {
	if h.Kind != KindNote {
		s.measure(h)
		return nil
	}
	text, err := s.noteText(h.Hash)
	if err != nil {
		return err
	}
	h.Text = *text
	return nil
}

// DB is the database of the volume, for the tables of other packages.
func (s *Store) DB() *sql.DB { return s.db }

// Locked runs a function while nothing can change the vault or its files.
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

// Close waits for the change under way.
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
func newID() string        { var id [16]byte; rand.Read(id[:]); return hex.EncodeToString(id[:]) }
func hash(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
