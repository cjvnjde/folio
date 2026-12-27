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
	"path/filepath"
	"reflect"

	"folio/internal/vault"
)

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
func (b blobs) put(ctx context.Context, src io.ReadSeeker, want string) (string, error) {
	size, err := src.Seek(0, io.SeekEnd)
	if err != nil {
		return "", errGit
	}
	if _, err := src.Seek(0, io.SeekStart); err != nil {
		return "", errGit
	}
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
	oid, err := b.put(ctx, bytes.NewReader(data), "")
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

// file stores the content of a note or an attachment. It comes from Folio's own copy:
// the working file can change meanwhile, or be one that Folio can't read for now.
func (w *Worker) file(ctx context.Context, b blobs, e item, prev object) (object, error) {
	if c, ok := w.cached[e.Path]; ok && c.hash == e.Hash && c.obj == prev {
		return c.obj, nil
	}
	content, err := w.store.Stored(e.Hash)
	if errors.Is(err, os.ErrNotExist) {
		return object{}, errMoved // deleted for good since the manifest was read
	}
	if err != nil {
		return object{}, errGit
	}
	defer content.Close()
	oid, err := b.put(ctx, content, e.Hash)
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
// reads and every Git process run outside it. The contents must match the hashes
// in that metadata, or no ref is advanced.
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
		obj, err := w.file(ctx, blobs, e, prev[e.Path])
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
