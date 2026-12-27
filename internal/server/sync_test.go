package server

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"folio/internal/vault"
)

func TestRetriedChangeKeepsItsReceipt(t *testing.T) {
	a := signedIn(t)
	op := a.stamp(vault.Operation{Kind: vault.OpKindCreate, EntityID: random(), Path: "Draft.md", Text: "one"})
	first := decode[Page](t, a.change(op, 200))
	again := decode[Page](t, a.change(op, 200))
	if len(first.Receipts) != 1 || first.Receipts[0].OpID != op.OpID || len(again.Receipts) != 1 || again.Receipts[0] != first.Receipts[0] {
		t.Fatalf("first %+v, then %+v", first, again)
	}
	other := op
	other.DeviceID = "some-other-browser"
	a.change(other, 422)
	other = op
	other.Text += "changed"
	a.change(other, 422)
	a.call("POST", "/api/sync", `{"operations":[{"text":"\ud800"}]}`, 400)
	a.call("POST", "/api/sync", `{"operations":[]}`, 400)
	a.change(vault.Operation{Kind: vault.OpKindAsset, EntityID: random(), Path: "a.png"}, 400)
}

func TestRejectedBatchKeepsWhatCameBefore(t *testing.T) {
	a := signedIn(t)
	note := a.createNote("Old.md", "text")
	a.change(vault.Operation{Kind: vault.OpKindTrash, EntityID: note.ID, BaseRevision: note.Revision}, 200)
	a.call("DELETE", "/api/trash", "", 200)

	created := a.stamp(vault.Operation{Kind: vault.OpKindCreate, EntityID: random(), Path: "Independent.md", Text: "saved"})
	late := a.stamp(vault.Operation{Kind: vault.OpKindEdit, EntityID: note.ID, BaseRevision: 1, Text: "kept locally"})
	w := a.call("POST", "/api/sync", encode(t, SyncRequest{Operations: []vault.Operation{created, late}}), 404)
	if failed := decode[SyncFailure](t, w); failed.FailedOpID != late.OpID || !failed.Purged || len(failed.Receipts) != 1 || failed.Receipts[0].OpID != created.OpID {
		t.Fatalf("missing partial acknowledgements: %+v", failed)
	}
}

// The requests that still run when the server stops are cancelled.
func TestBatchThatIsCutOffIsNotASuccess(t *testing.T) {
	a := signedIn(t)
	op := a.stamp(vault.Operation{Kind: vault.OpKindCreate, EntityID: random(), Path: "Later.md", Text: "sent again"})
	stopped, stop := context.WithCancel(t.Context())
	stop()
	body := encode(t, SyncRequest{Operations: []vault.Operation{op}})
	w := a.send(a.request("POST", "/api/sync", body).WithContext(stopped), 503)
	if failed := decode[SyncFailure](t, w); failed.FailedOpID != op.OpID || failed.Purged || len(failed.Receipts) != 0 {
		t.Fatalf("%+v", failed)
	}
	a.call("POST", "/api/sync", body, 200)
}

func TestTrash(t *testing.T) {
	a := signedIn(t)
	note := a.createNote("Draft.md", "text")
	kept := a.createNote("Kept.md", "text")
	const chat = `INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished) VALUES(?,?,'chat','prompt','answer',1,2)`
	if _, err := a.store.DB().Exec(chat, "initial", note.ID); err != nil {
		t.Fatal(err)
	}
	trashed := decode[Page](t, a.change(vault.Operation{Kind: vault.OpKindTrash, EntityID: note.ID, BaseRevision: note.Revision}, 200)).Receipts[0]

	restore := encode(t, a.stamp(vault.Operation{BaseRevision: trashed.Revision}))
	if r := decode[vault.Receipt](t, a.call("POST", "/api/files/"+note.ID+"/restore", restore, 200)); r.Deleted || r.Path != "Draft.md" {
		t.Fatalf("restored: %+v", r)
	}
	a.call("POST", "/api/files/missing/restore", encode(t, a.stamp(vault.Operation{BaseRevision: 1})), 404)

	a.change(vault.Operation{Kind: vault.OpKindTrash, EntityID: note.ID}, 200)
	a.call("GET", "/api/files/"+note.ID+"/history", "", 200)
	a.call("DELETE", "/api/trash", "", 200)
	a.call("GET", "/api/files/"+note.ID+"/history", "", 404)
	if tree := decode[Tree](t, a.call("GET", "/api/tree", "", 200)); len(tree.Entries) != 1 || tree.Entries[0].ID != kept.ID {
		t.Fatalf("left over: %+v", tree)
	}
	// A reply that was still running must not bring the chat back.
	if _, err := a.store.DB().Exec(chat, "late", note.ID); err != nil {
		t.Fatal(err)
	}
	var turns int
	if err := a.store.DB().QueryRow(`SELECT count(*) FROM ai_turns WHERE document_id=?`, note.ID).Scan(&turns); err != nil || turns != 0 {
		t.Fatalf("purged chat still present: %d, %v", turns, err)
	}
	// The change feed cannot replay across a purge.
	a.call("GET", "/api/changes?after=0", "", 410)
}

func TestHistoryTellsWhatTheAssistantWrote(t *testing.T) {
	a := signedIn(t)
	note := a.createNote("Draft.md", "one")
	source := func() vault.Source {
		t.Helper()
		versions := decode[[]vault.Revision](t, a.call("GET", "/api/files/"+note.ID+"/history", "", 200))
		return versions[0].Source
	}
	edit := func(text string, assisted bool) vault.Operation {
		op := vault.Operation{Kind: vault.OpKindEdit, EntityID: note.ID, BaseRevision: note.Revision, Text: text, Assisted: assisted}
		note = decode[Page](t, a.change(op, 200)).Receipts[0]
		return op
	}
	edit("two", true)
	if got := source(); got != vault.SourceAssistant {
		t.Errorf("an edit of the assistant is from %q", got)
	}
	// A browser can say that the assistant wrote something, but not that anything else did.
	op := edit("three", false)
	if got := source(); got != vault.SourceBrowser {
		t.Errorf("an edit of the owner is from %q", got)
	}
	op.BaseRevision, op.Text, op.Source = note.Revision, "four", vault.SourceTask
	a.change(op, 200)
	if got := source(); got != vault.SourceBrowser {
		t.Errorf("a browser chose the source %q", got)
	}
}

func TestChangesContinueFromACursor(t *testing.T) {
	a := signedIn(t)
	first, second := a.createNote("One.md", "1"), a.createNote("Two.md", "2")
	page := decode[Page](t, a.call("GET", "/api/changes?after=0", "", 200))
	if len(page.Receipts) != 2 || page.Receipts[0].ID != first.ID || page.Cursor != second.Cursor {
		t.Fatalf("changes: %+v", page)
	}
	page = decode[Page](t, a.call("GET", "/api/changes?after="+encode(t, page.Cursor), "", 200))
	if len(page.Receipts) != 0 || page.Cursor != second.Cursor {
		t.Fatalf("no more changes: %+v", page)
	}
	a.call("GET", "/api/changes?after=-1", "", 400)
	a.call("GET", "/api/changes", "", 400)
}

func TestEventsFollowTheVaultAndEndWithTheSession(t *testing.T) {
	a := signedIn(t)
	server := httptest.NewServer(a.handler)
	defer server.Close()
	r, err := http.NewRequestWithContext(t.Context(), "GET", server.URL+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range a.cookies {
		r.AddCookie(c)
	}
	res, err := server.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if typ := res.Header.Get("Content-Type"); res.StatusCode != 200 || typ != "text/event-stream" {
		t.Fatal(res.StatusCode, typ)
	}
	stream := bufio.NewReader(res.Body)
	event := func(name ...string) {
		t.Helper()
		for _, want := range append(name, "data: {}\n", "\n") {
			if line, err := stream.ReadString('\n'); err != nil || line != want {
				t.Fatalf("got %q %v, want %q", line, err, want)
			}
		}
	}
	event() // on connection
	a.createNote("One.md", "text")
	event()
	a.size(`{"entry":"note","id":"one",`+aPicture+`,"size":{"width":300,"height":0}}`, 200)
	event("event: sizes\n")

	a.call("DELETE", "/api/session", "", 200)
	if _, err := a.store.Apply(a.stamp(vault.Operation{Kind: vault.OpKindCreate, EntityID: random(), Path: "Two.md"})); err != nil {
		t.Fatal(err)
	}
	if rest, err := io.ReadAll(stream); err != nil || len(rest) != 0 {
		t.Fatalf("still streaming after signing out: %q %v", rest, err)
	}
}
