package backup

import (
	"bytes"
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"maps"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"folio/internal/vault"
)

// The vault writes these files and says what is in them. A checkpoint records
// them, and an import reads them from the commits of the remote.
const (
	manifestName = vault.ManifestFile
	threadDir    = vault.ThreadDir
)

type (
	item     = vault.Portable
	manifest = vault.Manifest
)

func threadName(id string) string { return vault.ThreadFile(id) }
func threadID(name string) string {
	id := strings.TrimSuffix(strings.TrimPrefix(name, threadDir), ".json")
	if threadName(id) == name && vault.ValidID(id) {
		return id
	}
	return ""
}

// allowed tells whether a commit may have a file with this path, here and at the
// remote. The manifest lists what the vault has. This second filter keeps out keys,
// databases and leftovers of programs that got into the vault by accident. The owner
// sees what it leaves out, and docs/maintain/git.md describes the names.
func allowed(name string) bool {
	if name == manifestName || threadID(name) != "" {
		return true
	}
	if !harmless(name) {
		return false
	}
	name = strings.ToLower(name)
	base, ext := path.Base(name), path.Ext(name)
	switch ext {
	case ".md":
		return true
	case ".sqlite", ".sqlite3", ".db", ".sqlite-wal", ".sqlite-shm", ".sqlite-journal", ".db-wal", ".db-shm", ".db-journal", ".tmp", ".temp", ".log", ".swp", ".swo", ".bak", ".cache", ".env", ".pem", ".key", ".p12", ".pfx", ".jks", ".kdbx":
		return false
	}
	if strings.HasSuffix(base, "~") || strings.HasPrefix(base, "#") || strings.HasPrefix(base, "session.") {
		return false
	}
	// Programs use these folders, but people have notes with pictures in them as well.
	// Only what looks like a file of a program stays out: one without an extension, as
	// in recovery/blobs, or one that seems to hold a secret.
	shared := slices.ContainsFunc(strings.Split(name, "/"), func(part string) bool {
		switch part {
		case "state", "recovery", "cache", "caches", "tmp", "temp", "sessions", "logs", "chats":
			return true
		}
		return false
	})
	return !shared || ext != "" && !secretFile.MatchString(base)
}

var secretFile = regexp.MustCompile(`passw|secret|credential|token|(private|api)[ _-]?key|id_(rsa|ed25519|ecdsa)`)

// harmless tells whether no part of a path names keys, passwords or packages of
// code. That counts for notes and folders as well.
func harmless(name string) bool {
	if !vault.ValidPath(name) || strings.ContainsAny(name, "\x00\n\r\\") {
		return false
	}
	for part := range strings.SplitSeq(strings.ToLower(name), "/") {
		switch part {
		case "node_modules", "credentials", "secrets", "id_rsa", "id_ed25519", "id_ecdsa", "authorized_keys", "known_hosts":
			return false
		}
		for _, prefix := range []string{"credentials.", "secret.", "secrets.", "password.", "token.", "private_key.", "service-account."} {
			if strings.HasPrefix(part, prefix) {
				return false
			}
		}
	}
	return true
}

// recordable tells whether an entry of the vault may be in the manifest.
func recordable(e vault.Entry) bool {
	if e.Kind == vault.KindFolder {
		return harmless(e.Path)
	}
	return allowed(e.Path)
}

// outermost lists entries by path. A folder ends in a slash and stands for all
// that is in it.
func outermost(entries []item) []string {
	names := make([]string, len(entries))
	for i, e := range entries {
		names[i] = e.Path
		if e.Kind == vault.KindFolder {
			names[i] += "/"
		}
	}
	slices.Sort(names)
	folder := ""
	return slices.DeleteFunc(names, func(name string) bool {
		if folder != "" && strings.HasPrefix(name, folder) {
			return true
		}
		if strings.HasSuffix(name, "/") {
			folder = name
		}
		return false
	})
}

type cachedFile struct {
	hash string
	obj  object
}
type snapshot struct {
	head, branch string
	files        tree
}

// Open through a confined root and reject even in-vault symlinks. Pass only
// file descriptors/bytes to hash-object; it never interprets attributes,
// filters, paths or submodules.
func regular(root *os.Root, name string) (*os.File, error) {
	for i := range len(name) + 1 {
		if i != len(name) && name[i] != '/' {
			continue
		}
		st, err := root.Lstat(name[:i])
		if err != nil {
			return nil, err
		}
		if i < len(name) && !st.IsDir() || i == len(name) && !st.Mode().IsRegular() {
			return nil, errUnsafe
		}
	}
	return root.Open(name)
}

func readFile(root *os.Root, name string) ([]byte, error) {
	f, err := regular(root, name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(f)
}

func (w *Worker) inventory(root *os.Root) (manifest, map[string][]byte, error) {
	var m manifest
	metadata := map[string][]byte{}
	err := w.store.Locked(func() error {
		raw, err := readFile(root, manifestName)
		if err != nil || json.Unmarshal(raw, &m) != nil || m.Version != vault.ManifestVersion {
			return errors.New("portable manifest unavailable; reconcile the vault and retry")
		}
		st, err := root.Lstat(".workspace/threads")
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil || !st.IsDir() {
			return errUnsafe
		}
		dir, err := root.Open(".workspace/threads")
		if err != nil {
			return errGit
		}
		defer dir.Close()
		entries, err := dir.ReadDir(-1)
		if err != nil {
			return errGit
		}
		live := map[string]bool{}
		for _, e := range m.Entries {
			if e.Kind == vault.KindNote && !e.Deleted && allowed(e.Path) {
				live[e.ID] = true
			}
		}
		for _, entry := range entries {
			name := threadDir + entry.Name()
			if !live[threadID(name)] {
				continue
			}
			data, err := readFile(root, name)
			if err != nil {
				return errGit
			}
			metadata[name] = data
		}
		return nil
	})
	return m, metadata, err
}

var errMoved = errors.New("vault changed during checkpoint; retry after filesystem reconciliation")

// blobs stores content in the repository. Starting Git takes much longer than
// reading a note, so it only runs for what the last checkpoint doesn't have.
type blobs struct {
	repo  git
	new   func() hash.Hash
	known map[string]bool
}

func (g git) blobs(ctx context.Context, prev tree) (blobs, error) {
	b := blobs{repo: g, new: sha1.New, known: make(map[string]bool, len(prev))}
	format, err := g.run(ctx, nil, "rev-parse", "--show-object-format")
	if err != nil {
		return b, errGit
	}
	if format == "sha256" {
		b.new = sha256.New
	}
	for _, obj := range prev {
		b.known[obj.oid] = true
	}
	return b, nil
}

// put returns the ID of the content, which must have this SHA-256 if one is given.
func (b blobs) put(ctx context.Context, src io.ReadSeeker, size int64, want string) (string, error) {
	sum, id := sha256.New(), b.new()
	fmt.Fprintf(id, "blob %d\x00", size)
	if _, err := io.Copy(io.MultiWriter(sum, id), src); err != nil {
		return "", errGit
	}
	if want != "" && hex.EncodeToString(sum.Sum(nil)) != want {
		return "", errMoved
	}
	oid := hex.EncodeToString(id.Sum(nil))
	if b.known[oid] {
		return oid, nil
	}
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return "", errGit
	}
	stored, err := b.repo.run(ctx, src, "hash-object", "-w", "--no-filters", "--stdin")
	if err != nil {
		return "", errGit
	}
	if stored != oid {
		return "", errMoved
	}
	return oid, nil
}

// metadata stores the manifest or the comments of a note. Comments also have the
// revision of their note, which every Folio counts by itself. If nothing else is
// different, the committed file stays.
func (w *Worker) metadata(ctx context.Context, b blobs, name string, data []byte, committed object) (cachedFile, error) {
	hash := fmt.Sprintf("%x", sha256.Sum256(data))
	if c, ok := w.cached[name]; ok && c.hash == hash && c.obj == committed {
		return c, nil
	}
	if threadID(name) != "" && committed.oid != "" {
		raw, err := b.repo.run(ctx, nil, "cat-file", "blob", committed.oid)
		if err != nil {
			return cachedFile{}, errGit
		}
		if sameComments(data, []byte(raw)) {
			return cachedFile{hash, committed}, nil
		}
	}
	oid, err := b.put(ctx, bytes.NewReader(data), int64(len(data)), "")
	return cachedFile{hash, object{"100644", oid}}, err
}

func sameComments(a, b []byte) bool {
	var threads [2][]vault.Thread
	for i, raw := range [][]byte{a, b} {
		if json.Unmarshal(raw, &threads[i]) != nil {
			return false
		}
		for j := range threads[i] {
			threads[i][j].BaseRevision = 0
		}
	}
	return reflect.DeepEqual(threads[0], threads[1])
}

// entries reads the manifest of a commit, by ID. It is empty for one without a manifest.
func (g git) entries(ctx context.Context, files tree) (map[string]item, error) {
	entries := map[string]item{}
	obj, ok := files[manifestName]
	if !ok {
		return entries, nil
	}
	var m manifest
	raw, err := g.run(ctx, nil, "cat-file", "blob", obj.oid)
	if err != nil || json.Unmarshal([]byte(raw), &m) != nil || m.Version != vault.ManifestVersion {
		return nil, errUnsafe
	}
	for _, e := range m.Entries {
		entries[e.ID] = e
	}
	return entries, nil
}

func (w *Worker) file(ctx context.Context, root *os.Root, b blobs, e item, prev object) (object, error) {
	if c, ok := w.cached[e.Path]; ok && c.hash == e.Hash && c.obj == prev {
		return c.obj, nil
	}
	f, err := regular(root, e.Path)
	if err != nil {
		return object{}, errGit
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return object{}, errGit
	}
	oid, err := b.put(ctx, f, st.Size(), e.Hash)
	if err != nil {
		return object{}, err
	}
	mode := "100644"
	if prev.mode == "100755" {
		mode = prev.mode
	}
	return object{mode, oid}, nil
}

// Hold the writer lock just long enough to copy portable metadata. All large
// reads and every Git process run outside it. A changed file must match the
// captured hash, or no ref is advanced.
//
// In a merge, second is the commit of the remote. It also lists what it leaves out.
func (w *Worker) stage(ctx context.Context, prev tree, second string) (tree, map[string]cachedFile, []string, error) {
	root, err := os.OpenRoot(w.repo.dir)
	if err != nil {
		return nil, nil, nil, errGit
	}
	defer root.Close()
	m, metadata, err := w.inventory(root)
	if err != nil {
		return nil, nil, nil, err
	}
	names := []string{manifestName}
	for name := range metadata {
		names = append(names, name)
	}
	for _, e := range m.Entries {
		if !e.Deleted && recordable(e.Entry) {
			names = append(names, e.Path)
		}
	}
	managed := make(map[string]bool)
	recorded, err := w.repo.entries(ctx, prev)
	if err != nil {
		return nil, nil, nil, err
	}
	for _, e := range recorded {
		if allowed(e.Path) && e.Kind != vault.KindFolder {
			managed[e.Path] = true
			names = append(names, e.Path)
		}
	}
	theirs, err := w.repo.tree(ctx, second)
	if err != nil {
		return nil, nil, nil, err
	}
	incoming, err := w.repo.entries(ctx, theirs)
	if err != nil {
		return nil, nil, nil, err
	}
	maps.Copy(recorded, incoming)
	for name, obj := range prev {
		if threadID(name) != "" {
			managed[name] = true
			names = append(names, name)
		} else if _, ok := prev[manifestName]; !ok && vault.ValidPath(name) && allowed(name) && (obj.mode == "100644" || obj.mode == "100755") {
			// On initial import, a missing ordinary tracked file can be an
			// unstaged deletion predating Folio. Preserve it in this snapshot.
			if _, err := root.Lstat(name); errors.Is(err, os.ErrNotExist) {
				managed[name] = true
				names = append(names, name)
			}
		}
	}
	ignored, err := w.repo.ignored(ctx, names)
	if err != nil {
		return nil, nil, nil, err
	}
	blobs, err := w.repo.blobs(ctx, prev)
	if err != nil {
		return nil, nil, nil, err
	}
	next := make(map[string]cachedFile)
	files := tree{}
	portable := m.Entries[:0]
	var left []item
	token := filepath.Clean(w.remote.TokenFile)
	for _, e := range m.Entries {
		if e.Deleted || !recordable(e.Entry) || ignored[e.Path] || w.remote.TokenFile != "" && filepath.Join(w.repo.dir, e.Path) == token {
			if !e.Deleted {
				left = append(left, e)
			}
			delete(metadata, threadName(e.ID))
			continue
		}
		// Every Folio counts revisions and dates its folders by itself. What is still
		// the same keeps the line that it has in the commits.
		if old := recorded[e.ID]; old.Path == e.Path && old.Kind == e.Kind && old.Hash == e.Hash {
			portable = append(portable, old)
		} else {
			portable = append(portable, e)
		}
		if e.Kind == vault.KindFolder {
			continue
		}
		obj, err := w.file(ctx, root, blobs, e, prev[e.Path])
		if err != nil {
			return nil, nil, nil, err
		}
		next[e.Path] = cachedFile{e.Hash, obj}
		files[e.Path] = obj
	}
	m.Entries = portable
	metadata[manifestName], err = json.MarshalIndent(m, "", "  ")
	if err != nil {
		return nil, nil, nil, errGit
	}
	for name, data := range metadata {
		if ignored[name] {
			continue
		}
		committed, ok := theirs[name]
		if !ok {
			committed = prev[name]
		}
		c, err := w.metadata(ctx, blobs, name, data, committed)
		if err != nil {
			return nil, nil, nil, err
		}
		next[name], files[name] = c, c.obj
	}
	for name, obj := range prev {
		if !managed[name] || ignored[name] {
			if _, ok := files[name]; !ok {
				files[name] = obj
			}
		}
	}
	return files, next, outermost(left), nil
}

func (w *Worker) checkpoint(ctx context.Context, expected, second string) (_ snapshot, err error) {
	// Clear this before reading the vault: what changes from here on may not be
	// in the checkpoint.
	w.mu.Lock()
	w.status.Pending = false
	w.mu.Unlock()
	defer func() {
		if err != nil {
			w.changed()
		}
	}()
	g := w.repo
	branch, head, err := g.current(ctx)
	if err != nil {
		return snapshot{}, err
	}
	if second != "" && head != expected {
		return snapshot{}, errors.New("Git branch changed while integrating; retry")
	}
	prev, err := g.tree(ctx, head)
	if err != nil {
		return snapshot{}, err
	}
	files, next, left, err := w.stage(ctx, prev, second)
	if err != nil {
		return snapshot{}, err
	}
	delta := changes(prev, files)
	if len(delta) > 0 || second != "" {
		head, err = w.commit(ctx, branch, head, second, delta)
		if err != nil {
			return snapshot{}, err
		}
	}
	if head == "" {
		return snapshot{}, errors.New("no checkpointable files; check Git ignore rules")
	}
	commits, err := g.history(ctx, head)
	if err != nil {
		return snapshot{}, err
	}
	w.cached = next
	w.mu.Lock()
	w.status.Branch = branch
	w.status.Head = head
	w.status.Commits = commits
	w.status.LeftOut = left
	if len(commits) > 0 {
		w.status.LastCheckpoint = commits[0].At
	}
	w.mu.Unlock()
	return snapshot{head, branch, files}, nil
}

// A deletion is represented by a zero mode and a zero object of the repo's
// hash width. Apply deletions first to permit file/directory transitions.
func changes(prev, files tree) tree {
	delta := tree{}
	for name, old := range prev {
		if _, ok := files[name]; !ok {
			delta[name] = object{"0", strings.Repeat("0", len(old.oid))}
		}
	}
	for name, obj := range files {
		if obj != prev[name] {
			delta[name] = obj
		}
	}
	return delta
}

func (g git) update(ctx context.Context, delta tree, stage map[string]bool) error {
	var in bytes.Buffer
	for _, remove := range []bool{true, false} {
		for name, obj := range delta {
			if (obj.mode == "0") == remove && !stage[name] {
				fmt.Fprintf(&in, "%s %s\t%s%c", obj.mode, obj.oid, name, 0)
			}
		}
	}
	if in.Len() > 0 {
		if _, err := g.run(ctx, &in, "update-index", "-z", "--index-info"); err != nil {
			return errGit
		}
	}
	return nil
}

func (w *Worker) commit(ctx context.Context, branch, head, second string, delta tree) (string, error) {
	g := w.repo
	work, err := os.MkdirTemp(w.state, "git-index-")
	if err != nil {
		return "", errGit
	}
	defer os.RemoveAll(work)
	isolated := g.with("GIT_INDEX_FILE=" + filepath.Join(work, "index"))
	if head != "" {
		if _, err := isolated.run(ctx, nil, "read-tree", head); err != nil {
			return "", errGit
		}
	}
	if err := isolated.update(ctx, delta, nil); err != nil {
		return "", err
	}
	treeID, err := isolated.run(ctx, nil, "write-tree")
	if err != nil {
		return "", errGit
	}
	tip := second
	if same, err := g.continues(ctx, head, second, treeID); err != nil {
		return "", err
	} else if !same {
		args := []string{"commit-tree", treeID}
		message := "Workspace checkpoint"
		if head != "" {
			args = append(args, "-p", head)
		}
		if second != "" {
			args = append(args, "-p", second)
			message = "Integrate remote workspace"
		}
		if tip, err = g.run(ctx, nil, append(args, "-m", message)...); err != nil {
			return "", errGit
		}
	}
	if err := g.publish(ctx, branch, head, tip, delta); err != nil {
		return "", err
	}
	return tip, nil
}

// continues tells whether the commit of the remote comes after ours and has the same
// files as the vault now. Then the branch takes it over. A merge without a change
// would be news to another Folio at the same remote, which would answer with one of
// its own, and so on without an end.
func (g git) continues(ctx context.Context, head, second, treeID string) (bool, error) {
	if second == "" {
		return false, nil
	}
	theirs, err := g.run(ctx, nil, "rev-parse", "--verify", second+"^{tree}")
	if err != nil {
		return false, errGit
	}
	if theirs != treeID {
		return false, nil
	}
	_, err = g.run(ctx, nil, "merge-base", "--is-ancestor", head, second)
	if err != nil && !exited(err, 1) {
		return false, errGit
	}
	return err == nil, nil
}

// Preserve the user's staged entries, including an alternate staged version
// of a file we just checkpointed. Never use the real index as the commit tree.
func (g git) publish(ctx context.Context, branch, head, tip string, delta tree) error {
	index := filepath.Join(g.dir, ".git", "index")
	lock, err := os.OpenFile(index+".lock", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return errors.New("Git index locked; finish any active Git operation and retry")
	}
	published := false
	defer func() {
		if !published {
			os.Remove(lock.Name())
		}
	}()
	f, err := os.Open(index)
	exists := err == nil
	if exists {
		_, err = io.Copy(lock, f)
		f.Close()
	} else if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	if closeErr := lock.Close(); err != nil || closeErr != nil {
		return errGit
	}
	current, _, err := g.current(ctx)
	if err != nil || current != branch {
		return errGit
	}
	prepared := g.with("GIT_INDEX_FILE=" + lock.Name())
	if exists {
		args := []string{"ls-files", "-z", "--cached"}
		if head != "" {
			args = []string{"diff-index", "--cached", "--no-ext-diff", "--name-only", "--no-renames", "-z", head, "--"}
		}
		out, err := g.run(ctx, nil, args...)
		if err != nil {
			return errGit
		}
		stage := map[string]bool{}
		for name := range strings.SplitSeq(out, "\x00") {
			stage[name] = true
		}
		if err := prepared.update(ctx, delta, stage); err != nil {
			return err
		}
	} else {
		// Git treats an empty index file as corrupt. Copy a fully formed
		// temporary index into the held lock instead.
		data, err := os.MkdirTemp(filepath.Dir(index), "folio-")
		if err != nil {
			return errGit
		}
		defer os.RemoveAll(data)
		p := filepath.Join(data, "index")
		if _, err := g.with("GIT_INDEX_FILE="+p).run(ctx, nil, "read-tree", tip); err != nil {
			return errGit
		}
		if err := os.Rename(p, lock.Name()); err != nil {
			return errGit
		}
	}
	if _, err := g.run(ctx, nil, "update-ref", "-m", "Folio checkpoint", "refs/heads/"+branch, tip, head); err != nil {
		return errGit
	}
	if err := os.Rename(lock.Name(), index); err != nil {
		return errGit
	}
	published = true
	return nil
}
