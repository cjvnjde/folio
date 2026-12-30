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
	oid, err := p.repo.run(p.t.Context(), strings.NewReader(text), "hash-object", "-w", "--stdin")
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
	w.remote.Mode = ModeTwoWay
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

func TestNotesInFoldersWithNamesOfProgramsSync(t *testing.T) {
	first, remote := twoWay(t)
	createFolder(t, first, "folder", "Logs")
	create(t, first, "log", "Logs/Monday.md", "rain")
	connect(t, first)
	second := secondFolio(t, first)

	submit(t, second, vault.Operation{Kind: vault.OpKindEdit, EntityID: "log", Text: "sun"})
	create(t, second, "session", "Sessions/One.md", "hello")
	settle(t, second, first)
	remote.commit(tree{"Temp/From GitHub.md": remote.blob("new")})
	settle(t, first, second)

	want := map[string]string{
		"Logs": "/", "Logs/Monday.md": "sun", "Sessions": "/", "Sessions/One.md": "hello", "Temp": "/", "Temp/From GitHub.md": "new",
	}
	expect(t, first, want)
	expect(t, second, want)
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

func TestRevertedDeletionBringsTheFileBack(t *testing.T) {
	for name, op := range map[string]vault.Operation{
		"note":       {Kind: vault.OpKindCreate, Path: "lake.md", Text: "lake"},
		"attachment": {Kind: vault.OpKindAsset, Path: "lake.bin", Data: []byte("lake")},
	} {
		t.Run(name, func(t *testing.T) {
			w, remote := twoWay(t)
			op.EntityID = "file"
			submit(t, w, op)
			connect(t, w)
			before := w.Status().Head
			trash(t, w, "file")
			syncNow(t, w, false)

			remote.revert(before)
			syncNow(t, w, false)

			expect(t, w, map[string]string{op.Path: "lake"})
			if got := run(t, remote.repo, "show", "HEAD:"+op.Path); got != "lake" {
				t.Fatalf("remote has %q", got)
			}
		})
	}
}

// The server can stop after it applied remote changes and before it recorded
// that in a merge commit. The remote may have moved on by the next start.
func TestInterruptedImportContinues(t *testing.T) {
	add := func(p peer, name, text string, declared bool) string {
		delta := tree{name: p.blob(text)}
		if declared {
			m := p.manifest()
			m.Entries = append(m.Entries, item{Entry: vault.Entry{ID: digest(name)[:32], Kind: vault.KindNote, Path: name}})
			delta[manifestName] = p.declare(m)
		}
		return p.commit(delta)
	}
	for name, declared := range map[string]bool{"from another Folio": true, "from a Git client": false} {
		t.Run(name, func(t *testing.T) {
			w, remote := twoWay(t)
			create(t, w, "note", "todo.md", "todo")
			connect(t, w)
			base := w.Status().Head
			tip := add(remote, "first.md", "one", declared)
			local := w.repo.with("GIT_ALLOW_PROTOCOL=file", "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=protocol.file.allow", "GIT_CONFIG_VALUE_0=always")
			run(t, local, "fetch", "-q", "--no-write-fetch-head", remote.repo.dir, "main")
			if err := w.integrate(t.Context(), t.TempDir(), base, tip); err != nil {
				t.Fatal(err)
			}

			add(remote, "second.md", "two", declared)
			syncNow(t, w, false)

			expect(t, w, map[string]string{"todo.md": "todo", "first.md": "one", "second.md": "two"})
		})
	}
}

func TestNoteThatFolioCannotReadIsNamedWhenItStopsAnImport(t *testing.T) {
	w, remote := twoWay(t)
	create(t, w, "note", "note.md", "text")
	connect(t, w)
	remote.commit(tree{"note.md": remote.blob("new text")})
	write(t, w.repo.dir, "note.md", "caf\xe9")
	err := w.Sync(t.Context(), false)
	if err == nil || !strings.Contains(err.Error(), `"note.md" on the server is not UTF-8 text`) {
		t.Fatal(err)
	}
}

func TestNewFileCanTakeThePathOfAMovedOne(t *testing.T) {
	w, remote := twoWay(t)
	create(t, w, "note", "lake.md", "lake")
	connect(t, w)

	m := remote.manifest()
	m.Entries[0].Path = "alpine lake.md"
	remote.commit(tree{"lake.md": removed, "alpine lake.md": remote.blob("lake"), manifestName: remote.declare(m)})
	remote.commit(tree{"lake.md": remote.blob("another lake")})
	syncNow(t, w, false)

	expect(t, w, map[string]string{"alpine lake.md": "lake", "lake.md": "another lake"})
	if e, _ := w.store.Lookup("note"); e.Path != "alpine lake.md" {
		t.Fatalf("the moved note is now %q", e.Path)
	}
}

func TestFolderRenamedOnBothSidesIsNotDoubled(t *testing.T) {
	first, _ := twoWay(t)
	createFolder(t, first, "folder", "Trips")
	create(t, first, "note", "Trips/lake.md", "lake")
	connect(t, first)
	second := secondFolio(t, first)

	submit(t, first, vault.Operation{Kind: vault.OpKindMove, EntityID: "folder", Path: "Travel"})
	time.Sleep(10 * time.Millisecond)
	submit(t, second, vault.Operation{Kind: vault.OpKindMove, EntityID: "folder", Path: "Journeys"})
	settle(t, first, second)

	want := map[string]string{"Journeys": "/", "Journeys/lake.md": "lake"}
	expect(t, first, want)
	expect(t, second, want)
}

// Each Folio imports what the other one pushed. That is no news to answer.
func TestTwoFoliosComeToRest(t *testing.T) {
	first, remote := twoWay(t)
	createFolder(t, first, "folder", "Trips")
	create(t, first, "note", "Trips/lake.md", "lake")
	connect(t, first)
	second := secondFolio(t, first)

	create(t, first, "one", "one.md", "1")
	create(t, second, "two", "two.md", "2")
	// The Folios count the revisions of a note by themselves.
	for _, text := range []string{"the lake", "the blue lake"} {
		submit(t, first, vault.Operation{Kind: vault.OpKindEdit, EntityID: "note", Text: text})
	}
	settle(t, first, second)
	comment := vault.Thread{ID: "comment", DocumentID: "note", Status: vault.ThreadStatusOpen, Quote: "blue", From: 4, To: 8, Messages: []vault.Message{{ID: "message", Author: "owner", Text: "Really?"}}}
	submit(t, second, vault.Operation{Kind: vault.OpKindThread, EntityID: "note", Thread: &comment})
	settle(t, first, second)
	tip := run(t, remote.repo, "rev-parse", "HEAD")
	settle(t, first, second)

	if now := run(t, remote.repo, "rev-parse", "HEAD"); now != tip {
		t.Fatalf("%s more commits without a change", run(t, remote.repo, "rev-list", "--count", tip+".."+now))
	}
	want := map[string]string{"Trips": "/", "Trips/lake.md": "the blue lake", "one.md": "1", "two.md": "2"}
	for _, w := range []*Worker{first, second} {
		expect(t, w, want)
		if head := w.Status().Head; head != tip {
			t.Fatalf("at %s instead of %s", head, tip)
		}
		if doc, err := w.store.Read("note"); err != nil || len(doc.Threads) != 1 {
			t.Fatalf("the note has the comments %+v, %v", doc.Threads, err)
		}
	}
}

func TestMaterializeUnchangedFileWithNewManifestID(t *testing.T) {
	_, remote := twoWay(t)
	note := remote.blob("hello world")
	m := manifest{Version: vault.ManifestVersion, Entries: []vault.Portable{{ID: "id2", Kind: vault.KindNote, Path: "note.md"}}}
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	mObj := remote.blob(string(raw))
	a := tree{"note.md": note}
	b := tree{"note.md": note, manifestName: mObj}
	stage := t.TempDir()
	c, err := remote.repo.materialize(t.Context(), stage, a, b)
	if err != nil {
		t.Fatal(err)
	}
	got, err := c.read(note)
	if err != nil || string(got) != "hello world" {
		t.Fatalf("expected unchanged note materialized for new manifest ID, got %q err=%v", got, err)
	}
}

func TestIntegrateRemovesStagingDir(t *testing.T) {
	w, remote := twoWay(t)
	connect(t, w)
	base := w.Status().Head
	tip := remote.commit(tree{"fresh.md": remote.blob("hi")})
	local := w.repo.with("GIT_ALLOW_PROTOCOL=file", "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=protocol.file.allow", "GIT_CONFIG_VALUE_0=always")
	run(t, local, "fetch", "-q", "--no-write-fetch-head", remote.repo.dir, "main")
	parent := t.TempDir()

	if err := w.integrate(t.Context(), parent, base, tip); err != nil {
		t.Fatalf("integrate failed: %v", err)
	}
	if left, err := os.ReadDir(parent); err != nil || len(left) != 0 {
		t.Fatalf("expected staging dir removed on success, got entries=%v err=%v", left, err)
	}

	if err := w.integrate(t.Context(), parent, base, "nonexistent-commit"); err == nil {
		t.Fatal("expected integrate to fail for unknown tip")
	}
	if left, err := os.ReadDir(parent); err != nil || len(left) != 0 {
		t.Fatalf("expected staging dir removed on error, got entries=%v err=%v", left, err)
	}
}
