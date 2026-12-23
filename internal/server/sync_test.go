package server

import (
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
