package backup

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

// peer is somebody else writing to the remote repository. It can be another
// Folio, or an ordinary Git client that knows nothing about the manifest.
type peer struct {
	t    *testing.T
	repo git
}

var removed = object{"0", strings.Repeat("0", 40)}

func (p peer) blob(text string) object {
	p.t.Helper()
	oid, err := p.repo.hash(p.t.Context(), strings.NewReader(text))
	if err != nil {
		p.t.Fatal(err)
	}
	return object{"100644", oid}
}

// later dates the commits of a repository after everything done so far. Git
// records whole seconds, and the later change wins.
func later(repo git) git {
	return repo.with("GIT_COMMITTER_DATE=" + time.Now().Add(3*time.Second).Format(time.RFC3339))
}

func (p peer) commit(delta tree) string {
	p.t.Helper()
	head := run(p.t, p.repo, "rev-parse", "HEAD")
	run(p.t, p.repo, "read-tree", head)
	if err := p.repo.update(p.t.Context(), delta, nil); err != nil {
		p.t.Fatal(err)
	}
	return p.publish(run(p.t, p.repo, "write-tree"))
}

// revert makes the files of an earlier commit current again.
func (p peer) revert(commit string) {
	p.t.Helper()
	p.publish(run(p.t, p.repo, "rev-parse", commit+"^{tree}"))
}

func (p peer) publish(files string) string {
	p.t.Helper()
	head := run(p.t, p.repo, "rev-parse", "HEAD")
	tip := run(p.t, later(p.repo), "commit-tree", files, "-p", head, "-m", "remote change")
	run(p.t, p.repo, "update-ref", "refs/heads/main", tip, head)
	return tip
}

func (p peer) manifest() manifest {
	p.t.Helper()
	var m manifest
	if err := json.Unmarshal([]byte(run(p.t, p.repo, "show", "HEAD:"+manifestName)), &m); err != nil {
		p.t.Fatal(err)
	}
	return m
}

func (p peer) declare(m manifest) object {
	p.t.Helper()
	raw, err := json.Marshal(m)
	if err != nil {
		p.t.Fatal(err)
	}
	return p.blob(string(raw))
}

// twoWay returns a worker that integrates changes from the returned remote.
func twoWay(t *testing.T) (*Worker, peer) {
	t.Helper()
	w := worker(t, t.TempDir())
	repo := serve(t, w)
	w.remote.mode = "two-way"
	return w, peer{t, repo}
}

// connect makes the first push, which needs a confirmation.
func connect(t *testing.T, w *Worker) {
	t.Helper()
	syncNow(t, w, false)
	syncNow(t, w, true)
}

// secondFolio starts another Folio on a copy of the vault, using the same remote.
func secondFolio(t *testing.T, w *Worker) *Worker {
	t.Helper()
	root := t.TempDir()
	if err := os.CopyFS(filepath.Join(root, "vault"), os.DirFS(w.repo.dir)); err != nil {
		t.Fatal(err)
	}
	other := worker(t, root)
	other.remote = w.remote
	connect(t, other)
	return other
}

// settle lets every worker sync until each has seen what the others made of
// its changes.
func settle(t *testing.T, workers ...*Worker) {
	t.Helper()
	for range 4 {
		for _, w := range workers {
			syncNow(t, w, false)
		}
	}
}

// files returns what the owner sees: the text of each note or attachment, and
// a slash for a folder.
func files(t *testing.T, w *Worker) map[string]string {
	t.Helper()
	out := map[string]string{}
	entries, _ := w.store.Tree()
	for _, e := range entries {
		if e.Deleted {
			continue
		}
		if e.Kind == vault.KindFolder {
			out[e.Path] = "/"
			continue
		}
		raw, err := os.ReadFile(filepath.Join(w.repo.dir, e.Path))
		if err != nil {
			t.Fatal(err)
		}
		out[e.Path] = string(raw)
	}
	return out
}

func expect(t *testing.T, w *Worker, want map[string]string) {
	t.Helper()
	if got := files(t, w); !maps.Equal(got, want) {
		t.Fatalf("files are %q, want %q", got, want)
	}
}

func create(t *testing.T, w *Worker, id, path, text string) {
	t.Helper()
	submit(t, w, vault.Operation{Kind: vault.OpKindCreate, EntityID: id, Path: path, Text: text})
}

func createFolder(t *testing.T, w *Worker, id, path string) {
	t.Helper()
	submit(t, w, vault.Operation{Kind: vault.OpKindCreate, FileKind: vault.KindFolder, EntityID: id, Path: path})
}

func trash(t *testing.T, w *Worker, id string) {
	t.Helper()
	submit(t, w, vault.Operation{Kind: vault.OpKindTrash, EntityID: id})
}

func TestLostManifestKeepsTheNotesInFolders(t *testing.T) {
	w, remote := twoWay(t)
	createFolder(t, w, "folder", "Trips")
	create(t, w, "inside", "Trips/lake.md", "lake")
	create(t, w, "outside", "todo.md", "todo")
	connect(t, w)

	remote.commit(tree{manifestName: removed})
	syncNow(t, w, false)

	expect(t, w, map[string]string{"Trips": "/", "Trips/lake.md": "lake", "todo.md": "todo"})
	if got := run(t, remote.repo, "show", "HEAD:Trips/lake.md"); got != "lake" {
		t.Fatalf("remote has %q", got)
	}
}

func TestNoteAddedToARemovedFolderSurvives(t *testing.T) {
	first, _ := twoWay(t)
	createFolder(t, first, "folder", "Trips")
	create(t, first, "old", "Trips/lake.md", "lake")
	connect(t, first)
	second := secondFolio(t, first)

	create(t, first, "new", "Trips/ridge.md", "ridge")
	trash(t, second, "folder")
	second.repo = later(second.repo)
	settle(t, second, first)

	want := map[string]string{"Trips": "/", "Trips/ridge.md": "ridge"}
	expect(t, first, want)
	expect(t, second, want)
}

func TestRemovedFolderGoesToTheTrash(t *testing.T) {
	first, _ := twoWay(t)
	createFolder(t, first, "folder", "Trips")
	create(t, first, "note", "Trips/lake.md", "lake")
	connect(t, first)
	second := secondFolio(t, first)

	trash(t, second, "folder")
	syncNow(t, second, false)
	syncNow(t, first, false)

	expect(t, first, map[string]string{})
}
