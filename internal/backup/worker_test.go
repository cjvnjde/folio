package backup

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/vault"
)

func run(t *testing.T, g git, args ...string) string {
	t.Helper()
	out, err := g.run(t.Context(), nil, args...)
	if err != nil {
		t.Fatalf("git %s: %v", args[0], err)
	}
	return out
}
func write(t *testing.T, dir, name, text string) {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}
func worker(t *testing.T, root string) *Worker {
	t.Helper()
	s, err := vault.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	w, err := New(root, s, Config{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { w.cancel(); w.unsubscribe(); s.Close() })
	return w
}
func syncNow(t *testing.T, w *Worker, confirm bool) {
	t.Helper()
	if err := w.Sync(t.Context(), confirm); err != nil {
		t.Fatal(err)
	}
}

// submit makes a change like the owner's browser would, based on the entry as
// it is now unless the operation names another revision.
func submit(t *testing.T, w *Worker, op vault.Operation) vault.Receipt {
	t.Helper()
	op.DeviceID = "browser"
	op.EditedAt = time.Now().UTC()
	op.DeviceSequence = time.Now().UnixNano()
	if op.OpID == "" {
		op.OpID = strconv.FormatInt(op.DeviceSequence, 10)
	}
	if e, ok := w.store.Lookup(op.EntityID); ok && op.BaseRevision == 0 {
		op.BaseRevision = e.Revision
	}
	r, err := w.store.Apply(op)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestExistingRepositoryKeepsBranchStagingAndIgnoredFiles(t *testing.T) {
	root := t.TempDir()
	g := git{dir: filepath.Join(root, "vault")}
	write(t, g.dir, "note.md", "original")
	run(t, g, "init", "--template=", "-b", "journal")
	write(t, g.dir, "removed.md", "not current")
	run(t, g, "add", "note.md", "removed.md")
	run(t, g, "commit", "-m", "initial")
	if err := os.Remove(filepath.Join(g.dir, "removed.md")); err != nil {
		t.Fatal(err)
	}
	old := run(t, g, "rev-parse", "HEAD")
	write(t, g.dir, "note.md", "staged")
	run(t, g, "add", "note.md")
	write(t, g.dir, "note.md", "authoritative")
	write(t, g.dir, ".gitignore", "ignored.md\n")
	write(t, g.dir, "ignored.md", "not for Git")
	write(t, g.dir, "secrets/key.txt", "not for Git")
	write(t, g.dir, "cache.db", "not for Git")
	write(t, g.dir, "-quote ' $(touch SHOULD_NOT_EXIST).md", "a file")
	write(t, g.dir, ".git/hooks/reference-transaction", "#!/bin/sh\nexit 1\n")
	if err := os.Chmod(filepath.Join(g.dir, ".git/hooks/reference-transaction"), 0700); err != nil {
		t.Fatal(err)
	}
	w := worker(t, root)
	syncNow(t, w, false)
	s := w.Status()
	if s.Branch != "journal" || run(t, g, "rev-parse", "HEAD^") != old {
		t.Fatal("rewrote existing history")
	}
	if run(t, g, "show", ":note.md") != "staged" || run(t, g, "show", "HEAD:note.md") != "authoritative" {
		t.Fatal("lost staging or current contents")
	}
	paths := run(t, g, "ls-tree", "-r", "--name-only", "HEAD")
	manifest := run(t, g, "show", "HEAD:"+manifestName)
	for _, name := range []string{"secrets", "ignored.md", "cache.db", ".gitignore", "removed.md"} {
		if strings.Contains(paths, name) || strings.Contains(manifest, name) {
			t.Fatalf("tracked excluded content: %q", name)
		}
	}
	if !strings.Contains(paths, "-quote '") {
		t.Fatal("literal path lost")
	}
	if _, err := os.Stat(filepath.Join(g.dir, "SHOULD_NOT_EXIST")); !os.IsNotExist(err) {
		t.Fatal("executed a file name")
	}
	syncNow(t, w, false)
	if run(t, g, "rev-parse", "HEAD") != s.Head {
		t.Fatal("empty checkpoint created")
	}
}

func TestShutdownGroupsMovesCommentsAndAttachments(t *testing.T) {
	w := worker(t, t.TempDir())
	r := submit(t, w, vault.Operation{Kind: "create", EntityID: "a", OpID: "one", Path: "a.md", Text: "passage"})
	syncNow(t, w, false)
	r = submit(t, w, vault.Operation{Kind: "move", EntityID: "a", OpID: "two", Path: "topic/b.md", BaseRevision: r.Revision})
	submit(t, w, vault.Operation{Kind: "thread", EntityID: "a", OpID: "three", BaseRevision: r.Revision, Thread: &vault.Thread{ID: "comment", Status: "open", Quote: "passage", To: 7, Messages: []vault.Message{{ID: "memo", Author: "owner", Text: "portable"}}}})
	submit(t, w, vault.Operation{Kind: "asset", EntityID: "blob", OpID: "four", Path: "image.bin", Data: []byte{3, 0, 7}})
	submit(t, w, vault.Operation{Kind: "create", FileKind: "folder", EntityID: "empty", OpID: "five", Path: "Empty"})
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	g := w.repo
	if run(t, g, "rev-list", "--count", "HEAD") != "2" || run(t, g, "show", "HEAD:topic/b.md") != "passage" || run(t, g, "show", "HEAD:image.bin") != "\x03\x00\x07" {
		t.Fatal("incorrect checkpoint grouping")
	}
	if _, err := g.run(t.Context(), nil, "cat-file", "-e", "HEAD:a.md"); err == nil {
		t.Fatal("old path retained")
	}
	if !strings.Contains(run(t, g, "show", "HEAD:"+manifestName), "Empty") || !strings.Contains(run(t, g, "show", "HEAD:"+threadName("a")), "portable") {
		t.Fatal("missing portable metadata")
	}
	if out := run(t, g, "status", "--porcelain"); out != "" {
		t.Fatalf("unexpected dirty index: %q", out)
	}
}

// Exercise the real Git HTTPS transport against a local smart HTTP endpoint,
// including TLS verification, header authentication and server-side pushes.
// onPush runs before the endpoint handles an upload.
func serve(t *testing.T, w *Worker, onPush ...func(*http.Request)) git {
	t.Helper()
	return serveCounting(t, w, new(atomic.Int64), onPush...)
}

// counting adds up the bytes of an answer.
type counting struct {
	http.ResponseWriter
	n *atomic.Int64
}

func (c counting) Write(b []byte) (int, error) {
	c.n.Add(int64(len(b)))
	return c.ResponseWriter.Write(b)
}

// serveCounting also tells how many bytes the endpoint sent to those who fetch.
func serveCounting(t *testing.T, w *Worker, fetched *atomic.Int64, onPush ...func(*http.Request)) git {
	t.Helper()
	root := t.TempDir()
	repo := git{dir: filepath.Join(root, "private.git")}
	if err := os.Mkdir(repo.dir, 0700); err != nil {
		t.Fatal(err)
	}
	run(t, repo, "init", "--template=", "--bare", "-b", "main")
	run(t, repo, "config", "http.receivepack", "true")
	backend := filepath.Join(run(t, repo, "--exec-path"), "git-http-backend")
	h := cgi.Handler{Path: backend, Dir: root, Env: []string{"GIT_PROJECT_ROOT=" + root, "GIT_HTTP_EXPORT_ALL=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1"}}
	ts := httptest.NewTLSServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		user, token, ok := r.BasicAuth()
		if !ok || user != "git" || token != "local-test" {
			http.Error(rw, "denied", http.StatusUnauthorized)
			return
		}
		if r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/git-receive-pack") {
			for _, f := range onPush {
				f(r)
			}
		}
		if strings.HasSuffix(r.URL.Path, "/git-upload-pack") {
			rw = counting{rw, fetched}
		}
		h.ServeHTTP(rw, r)
	}))
	t.Cleanup(ts.Close)
	cert := ts.Certificate()
	sum := sha256.Sum256(cert.RawSubjectPublicKeyInfo)
	write(t, root, "ca.crt", string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Raw})))
	write(t, root, "token", "local-test\n")
	w.remote.Mode = ModeBackup
	w.remote.URL = ts.URL + "/private.git"
	w.remote.TokenFile = filepath.Join(root, "token")
	w.remote.Pin = "sha256//" + base64.StdEncoding.EncodeToString(sum[:])
	w.remote.CAFile = filepath.Join(root, "ca.crt")
	return repo
}

// The first push is confirmed over HTTP and carries every attachment, so it
// must survive the request that started it.
func TestUploadOutlivesItsRequest(t *testing.T) {
	w := worker(t, t.TempDir())
	ctx, cancel := context.WithCancel(t.Context())
	repo := serve(t, w, func(*http.Request) {
		cancel()
		time.Sleep(100 * time.Millisecond)
	})
	syncNow(t, w, false)
	if err := w.Sync(ctx, true); err != nil || ctx.Err() == nil {
		t.Fatalf("upload ended with its request: %v", err)
	}
	if s := w.Status(); s.LastSuccess == "" || run(t, repo, "rev-parse", "HEAD") != s.Head {
		t.Fatal("remote was not updated")
	}
}

func TestStuckUploadEnds(t *testing.T) {
	// Swallow the upload and never answer, until the client hangs up.
	swallow := func(r *http.Request) {
		io.Copy(io.Discard, r.Body)
		<-r.Context().Done()
		panic(http.ErrAbortHandler)
	}
	t.Run("without traffic", func(t *testing.T) {
		w := worker(t, t.TempDir())
		w.remote.stall = time.Second
		serve(t, w, swallow)
		syncNow(t, w, false)
		if err := w.Sync(t.Context(), true); !errors.Is(err, errNetwork) {
			t.Fatalf("stalled upload: %v", err)
		}
	})
	t.Run("at shutdown", func(t *testing.T) {
		w := worker(t, t.TempDir())
		ctx, cancel := context.WithCancel(t.Context())
		serve(t, w, func(r *http.Request) {
			cancel()
			swallow(r)
		})
		syncNow(t, w, false)
		go w.Run(ctx)
		done := make(chan error, 1)
		go func() { done <- w.Sync(t.Context(), true) }()
		select {
		case err := <-done:
			if err == nil {
				t.Fatal("reported an unfinished upload as synced")
			}
		case <-time.After(10 * time.Second):
			t.Fatal("upload held up shutdown")
		}
	})
}

func TestRemoteConsentDivergenceIntegrationAndUnsafeTree(t *testing.T) {
	w := worker(t, t.TempDir())
	repo := serve(t, w)
	r := submit(t, w, vault.Operation{OpID: "seed", EntityID: "doc", Kind: "create", Path: "doc.md", Text: "alpha\nomega\n"})
	syncNow(t, w, false)
	s := w.Status()
	if !s.NeedsConfirm || !slices.Contains(s.Preview, "doc.md") || run(t, repo, "for-each-ref") != "" {
		t.Fatal("first push bypassed preview")
	}
	submit(t, w, vault.Operation{OpID: "more", EntityID: "another", Kind: "create", Path: "late.md", Text: "late"})
	syncNow(t, w, true)
	if !w.Status().NeedsConfirm || run(t, repo, "for-each-ref") != "" {
		t.Fatal("pushed a changed preview")
	}
	syncNow(t, w, true)
	if w.Status().LastSuccess == "" || run(t, repo, "rev-parse", "HEAD") != w.Status().Head {
		t.Fatal("remote was not updated")
	}
	// Write directly to the peer's objects, simulating an ordinary outside
	// editor that does not know about Folio metadata.
	peerCommit := func(delta tree) string {
		head := run(t, repo, "rev-parse", "HEAD")
		run(t, repo, "read-tree", head)
		if err := repo.update(t.Context(), delta, nil); err != nil {
			t.Fatal(err)
		}
		tip := run(t, repo, "commit-tree", run(t, repo, "write-tree"), "-p", head, "-m", "foreign")
		run(t, repo, "update-ref", "refs/heads/main", tip, head)
		return tip
	}
	blob := func(s string) string { return peer{t, repo}.blob(s).oid }
	tip := peerCommit(tree{"doc.md": {"100644", blob("alpha\nOMEGA\n")}, "new.bin": {"100644", blob("\x00\x01")}})
	submit(t, w, vault.Operation{OpID: "local", EntityID: "doc", Kind: "edit", BaseRevision: r.Revision, Text: "ALPHA\nomega\n"})
	if err := w.Sync(t.Context(), false); !errors.Is(err, errDiverged) {
		t.Fatalf("expected divergence, got %v", err)
	}
	local := w.Status().Head
	if run(t, repo, "rev-parse", "HEAD") != tip || run(t, w.repo, "show", "HEAD:doc.md") != "ALPHA\nomega" {
		t.Fatal("divergence modified the remote or stopped local commits")
	}
	w.remote.Mode = ModeTwoWay
	syncNow(t, w, false)
	if run(t, repo, "rev-parse", "HEAD^1") != local || run(t, repo, "rev-parse", "HEAD^2") != tip {
		t.Fatal("both histories were not retained")
	}
	if run(t, repo, "show", "HEAD:doc.md") != "ALPHA\nOMEGA" || run(t, repo, "show", "HEAD:new.bin") != "\x00\x01" {
		t.Fatal("wrong merged tree")
	}
	doc, err := w.store.Read("doc")
	if err != nil || doc.Text != "ALPHA\nOMEGA\n" {
		t.Fatal("not imported through vault")
	}
	// A second Folio writer can move the same ID, add real empty folders
	// and attach comments without changing the document's bytes.
	var m manifest
	if err := json.Unmarshal([]byte(run(t, repo, "show", "HEAD:"+manifestName)), &m); err != nil {
		t.Fatal(err)
	}
	for i, e := range m.Entries {
		if e.ID == "doc" {
			m.Entries[i].Path = "renamed.md"
			m.Entries[i].UpdatedAt = time.Now().UTC()
		}
	}
	m.Entries = append(m.Entries, item{Entry: vault.Entry{ID: "folder", Kind: "folder", Path: "Remote folder"}})
	manifestBytes, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	comments := `[{"id":"remark","documentId":"doc","status":"open","from":0,"to":5,"quote":"ALPHA","messages":[{"id":"reply","author":"owner","text":"remark"}]}]`
	peerCommit(tree{"doc.md": {"0", strings.Repeat("0", len(tip))}, "renamed.md": {"100644", blob(doc.Text)}, manifestName: {"100644", blob(string(manifestBytes))}, threadName("doc"): {"100644", blob(comments)}})
	syncNow(t, w, false)
	doc, err = w.store.Read("doc")
	if err != nil || doc.Path != "renamed.md" || len(doc.Threads) != 1 || doc.Threads[0].Quote != "ALPHA" {
		t.Fatalf("portable identity/comment lost: %+v %v", doc, err)
	}
	if folder, err := w.store.Read("folder"); err != nil || folder.Path != "Remote folder" {
		t.Fatalf("empty folder missing: %+v %v", folder, err)
	}
	peerCommit(tree{threadName("doc"): {"100644", blob(strings.Replace(comments, `"text":"remark"`, `"text":"updated"`, 1))}})
	syncNow(t, w, false)
	doc, err = w.store.Read("doc")
	if err != nil || len(doc.Threads) != 1 || doc.Threads[0].Messages[0].Text != "updated" {
		t.Fatalf("portable comment edit lost: %+v %v", doc, err)
	}
	peerCommit(tree{threadName("doc"): {"0", strings.Repeat("0", len(tip))}})
	syncNow(t, w, false)
	doc, err = w.store.Read("doc")
	if err != nil || len(doc.Threads) != 0 {
		t.Fatalf("portable comment deletion lost: %+v %v", doc, err)
	}
	submit(t, w, vault.Operation{OpID: "discard", EntityID: "another", Kind: "trash", BaseRevision: 1})
	if err := w.store.ClearTrash(); err != nil {
		t.Fatal(err)
	}
	peerCommit(tree{"late.md": {"100644", blob("late remote edit")}})
	syncNow(t, w, false)
	if _, err := w.store.History("another", 0, 0); !errors.Is(err, vault.ErrNotFound) || run(t, repo, "show", "HEAD^2:late.md") != "late remote edit" {
		t.Fatalf("remote edit should remain only in Git history: %v", err)
	}
	before := w.Status().Head
	peerCommit(tree{"evil": {"120000", blob("../state")}, "doc.md": {"100644", blob("unchosen")}})
	if err := w.Sync(t.Context(), false); !errors.Is(err, errUnsafe) {
		t.Fatalf("unsafe checkout not rejected: %v", err)
	}
	doc, err = w.store.Read("doc")
	if err != nil || doc.Text != "ALPHA\nOMEGA\n" || w.Status().Head != before {
		t.Fatal("partially applied untrusted proposal")
	}
}

// A change on the other side brings what is new, not once more all that is
// already here: with many attachments that would be gigabytes every time.
func TestFetchBringsOnlyWhatIsNew(t *testing.T) {
	w := worker(t, t.TempDir())
	var fetched atomic.Int64
	repo := serveCounting(t, w, &fetched)
	w.remote.Mode = ModeTwoWay
	// Bytes that don't get smaller in a pack, like those of a photo.
	photo := make([]byte, 400<<10)
	rand.Read(photo)
	submit(t, w, vault.Operation{Kind: vault.OpKindAsset, EntityID: "photo", Path: "photo.bin", Data: photo})
	syncNow(t, w, false)
	syncNow(t, w, true)
	if run(t, repo, "rev-parse", "HEAD") != w.Status().Head {
		t.Fatal("remote was not updated")
	}
	remote := peer{t, repo}
	for _, text := range []string{"one", "two"} {
		fetched.Store(0)
		tip := remote.commit(tree{"new.md": remote.blob(text)})
		syncNow(t, w, false)
		if run(t, repo, "rev-parse", "HEAD^2") != tip || run(t, w.repo, "show", "HEAD:new.md") != text {
			t.Fatal("the change did not arrive")
		}
		if n := fetched.Load(); n > 50<<10 {
			t.Fatalf("fetched %d bytes for a line of text", n)
		}
	}
}

// A sync that was killed can't clean up after itself.
func TestStartRemovesWhatAKilledSyncLeft(t *testing.T) {
	root := t.TempDir()
	w := worker(t, root)
	state := filepath.Join(root, "state")
	write(t, state, "git-peer-123/incoming-1/large.bin", "x")
	write(t, state, "git-index-456/index", "x")
	write(t, state, "other/kept", "x")
	before, _ := os.ReadDir(state)
	again, err := New(root, w.store, Config{})
	if err != nil {
		t.Fatal(err)
	}
	defer again.unsubscribe()
	after, _ := os.ReadDir(state)
	if _, err := os.Stat(filepath.Join(state, "other", "kept")); err != nil || len(after) != len(before)-2 {
		t.Fatalf("left %v of %v: %v", after, before, err)
	}
}

func TestRemoteErrorsDoNotBlockLocalCheckpoints(t *testing.T) {
	w := worker(t, t.TempDir())
	repo := serve(t, w)
	other := run(t, repo, "commit-tree", run(t, repo, "mktree"), "-m", "another root")
	run(t, repo, "update-ref", "refs/heads/main", other)
	syncNow(t, w, false)
	if err := w.Sync(t.Context(), true); !errors.Is(err, errUnrelated) {
		t.Fatalf("unrelated remote: %v", err)
	}
	w.remote.Pin = "sha256//" + base64.StdEncoding.EncodeToString(make([]byte, 32))
	syncNow(t, w, false)
	if err := w.Sync(t.Context(), true); !errors.Is(err, errNetwork) {
		t.Fatalf("wrong TLS pin: %v", err)
	}
	submit(t, w, vault.Operation{Kind: "create", OpID: "offline", EntityID: "local", Path: "offline.md", Text: "still writing"})
	if err := w.Sync(t.Context(), false); !errors.Is(err, errNetwork) {
		t.Fatalf("network error: %v", err)
	}
	if run(t, w.repo, "show", "HEAD:offline.md") != "still writing" || run(t, repo, "rev-parse", "HEAD") != other {
		t.Fatal("failed to isolate network failure")
	}
	s := w.Status()
	if s.LastSuccess != "" || strings.Contains(s.Error, w.remote.URL) || strings.Contains(s.Error, "local-test") {
		t.Fatal("incorrect or private error status")
	}
}

func TestFailureIsLoggedOnceAndStaysUntilASyncWorks(t *testing.T) {
	var out strings.Builder
	log.SetOutput(&out)
	defer log.SetOutput(os.Stderr)
	w := worker(t, t.TempDir())
	syncNow(t, w, false)
	logged := func(want ...string) {
		t.Helper()
		lines := strings.Split(strings.TrimSpace(out.String()), "\n")
		out.Reset()
		if len(lines) != len(want) {
			t.Fatalf("logged %q", lines)
		}
		for i := range want {
			if !strings.HasSuffix(lines[i], want[i]) {
				t.Fatalf("logged %q instead of %q", lines[i], want[i])
			}
		}
	}
	logged("")

	merging := filepath.Join(w.repo.dir, ".git", "MERGE_HEAD")
	write(t, w.repo.dir, ".git/MERGE_HEAD", "")
	for range 2 {
		if w.Sync(t.Context(), false) == nil {
			t.Fatal("ignored a merge")
		}
	}
	logged("git: finish the active Git operation, then retry")
	first := w.Status()
	if first.ErrorSince == "" || first.Error == "" || first.Busy {
		t.Fatalf("%+v", first)
	}

	if err := os.Remove(merging); err != nil {
		t.Fatal(err)
	}
	write(t, w.repo.dir, ".git/HEAD", run(t, w.repo, "rev-parse", "HEAD"))
	if w.Sync(t.Context(), false) == nil {
		t.Fatal("ignored a detached HEAD")
	}
	logged("git: Git HEAD must be on a local branch before checkpointing")
	if s := w.Status(); s.ErrorSince != first.ErrorSince || s.Error == first.Error {
		t.Fatalf("%+v", s)
	}

	write(t, w.repo.dir, ".git/HEAD", "ref: refs/heads/main\n")
	syncNow(t, w, false)
	logged("git: works again")
	if s := w.Status(); s.Error != "" || s.ErrorSince != "" {
		t.Fatalf("%+v", s)
	}
}

func TestTransportPolicy(t *testing.T) {
	w := worker(t, t.TempDir())
	r := remote{Config: Config{Branch: "main", Mode: ModeBackup, Pin: "sha256//" + base64.StdEncoding.EncodeToString(make([]byte, 32))}}
	for _, s := range []string{"http://example.org/repo", "file:///somewhere", "ssh://host/path", "ext::command", "https://user:pass@host/path", "https://host/path?token=x"} {
		r.URL = s
		if err := r.validate(t.Context(), w.repo); err == nil || strings.Contains(err.Error(), s) {
			t.Fatalf("accepted or exposed a private URL")
		}
	}
	r.URL = "https://example.org/repo"
	r.Pin = ""
	if err := r.validate(t.Context(), w.repo); err != nil {
		t.Fatalf("the pin is optional: %v", err)
	}
	for _, s := range []string{"sha256//", "sha256//c2hvcnQ=", base64.StdEncoding.EncodeToString(make([]byte, 32))} {
		r.Pin = s
		if err := r.validate(t.Context(), w.repo); err == nil {
			t.Fatalf("a malformed pin %q must not disable pinning", s)
		}
	}
}

// Hosts such as Dokploy only offer variables, so the remote must work without
// a mounted token or a pin, while certificate checks stay on.
func TestRemoteWithoutMountedSecrets(t *testing.T) {
	root := t.TempDir()
	w := worker(t, root)
	repo := serve(t, w)
	w, err := New(root, w.store, Config{Mode: ModeBackup, URL: w.remote.URL, CAFile: w.remote.CAFile, Token: " local-test\n"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { w.cancel(); w.unsubscribe() })
	submit(t, w, vault.Operation{OpID: "seed", EntityID: "doc", Kind: "create", Path: "doc.md", Text: "alpha\n"})
	syncNow(t, w, false)
	if s := w.Status(); !s.NeedsConfirm || s.Remote != w.remote.URL || run(t, repo, "for-each-ref") != "" {
		t.Fatal("first push bypassed preview")
	}
	syncNow(t, w, true)
	if run(t, repo, "rev-parse", "HEAD") != w.Status().Head {
		t.Fatal("remote was not updated")
	}

	good := w.remote
	for name, change := range map[string]func(*remote){
		"untrusted certificate":          func(r *remote) { r.CAFile = "" },
		"wrong token":                    func(r *remote) { r.Token = "wrong-secret" },
		"missing token":                  func(r *remote) { r.Token = "" },
		"unreadable file is no fallback": func(r *remote) { r.TokenFile = filepath.Join(root, "missing") },
	} {
		w.remote = good
		change(&w.remote)
		err := w.Sync(t.Context(), false)
		if err == nil {
			t.Fatalf("%s: accepted", name)
		}
		if s := w.Status().Error; s == "" || strings.Contains(s, "wrong-secret") || strings.Contains(s, "local-test") {
			t.Fatalf("%s: incorrect or private error status %q", name, s)
		}
	}
	w.remote = good
	syncNow(t, w, false)
}

func TestIdleCheckpoint(t *testing.T) {
	w := worker(t, t.TempDir())
	w.remote.Idle = 20 * time.Millisecond
	w.remote.Interval = 3 * time.Second
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); w.Run(ctx) }()
	defer func() { cancel(); <-done }()
	waitHead := func(old string) string {
		deadline := time.NewTimer(2 * time.Second)
		defer deadline.Stop()
		tick := time.NewTicker(10 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-deadline.C:
				t.Fatalf("no automatic checkpoint: %+v", w.Status())
			case <-tick.C:
				if s := w.Status(); s.Head != "" && s.Head != old && !s.Busy {
					return s.Head
				}
			}
		}
	}
	first := waitHead("")
	submit(t, w, vault.Operation{Kind: "create", OpID: "burst", EntityID: "a", Path: "a.md", Text: "auto"})
	waitHead(first)
	if run(t, w.repo, "show", "HEAD:a.md") != "auto" {
		t.Fatal("timer failed to save note")
	}
}

func TestChangeDuringACheckpointIsStillPending(t *testing.T) {
	// Hold the checkpoint after it has read the vault, before it is recorded.
	real, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	reached, proceed := filepath.Join(bin, "reached"), filepath.Join(bin, "proceed")
	write(t, bin, "git", `#!/bin/sh
case "$*" in *commit-tree*) touch "`+reached+`"; while ! test -e "`+proceed+`"; do sleep 0.01; done;; esac
exec "`+real+`" "$@"
`)
	if err := os.Chmod(filepath.Join(bin, "git"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	w := worker(t, t.TempDir())
	done := make(chan error, 1)
	go func() { done <- w.Sync(t.Context(), false) }()
	for {
		if _, err := os.Stat(reached); err == nil {
			break
		}
		time.Sleep(time.Millisecond)
	}
	w.changed()
	write(t, bin, "proceed", "")
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if !w.Status().Pending {
		t.Fatal("reported a change as saved that the checkpoint does not have")
	}
	syncNow(t, w, false)
	if w.Status().Pending {
		t.Fatal("still pending after a checkpoint")
	}
}
