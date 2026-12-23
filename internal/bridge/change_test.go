package bridge

import (
	"testing"
	"time"

	"folio/internal/vault"
)

func TestRevisionAndReplay(t *testing.T) {
	w := newWorkspace(t)
	client := w.client(t, "editor")
	create := createArgs{change{0, "create"}, "Shared/new.md", "alpha alpha"}
	created := call(t, client, "create_note", create, "")
	id := created["id"].(string)
	doc, err := w.store.Read(id)
	if err != nil {
		t.Fatal(err)
	}
	patch := patchArgs{change{doc.Revision, "patch"}, noteArgs{id}, "alpha", "beta"}
	call(t, client, "patch_note", patch, "text_mismatch")
	patch.ExpectedText = "alpha alpha"
	updated := call(t, client, "patch_note", patch, "")
	stale := patch
	stale.Key = "stale"
	stale.Replacement = "must not overwrite"
	rejected := call(t, client, "patch_note", stale, "stale_revision")
	if rejected["currentRevision"] != updated["revision"] {
		t.Fatal("missing conflict head")
	}
	if got := call(t, client, "patch_note", patch, ""); got["revision"] != updated["revision"] {
		t.Fatal("retry changed revision")
	}
	patch.Replacement = "other"
	call(t, client, "patch_note", patch, "idempotency_conflict")
	if got := call(t, client, "create_note", create, ""); got["revision"] != created["revision"] {
		t.Fatal("create replay lost initial receipt")
	}
	out := call(t, client, "read", noteArgs{id}, "")
	if out["text"] != "beta" {
		t.Fatalf("unexpected document: %v", out)
	}
	latest, err := w.store.Read(id)
	if err != nil {
		t.Fatal(err)
	}
	writer := w.client(t, "unrestricted")
	call(t, writer, "move_note", moveArgs{change{latest.Revision, "move"}, noteArgs{id}, "renamed.md"}, "")
	call(t, client, "read", noteArgs{id}, "not_found")
}

// A retry can arrive after the owner upgraded Folio, so what a vault holds of a
// call must keep its form.
func TestRetryOfACallFromAnEarlierVersion(t *testing.T) {
	w := newWorkspace(t)
	agent := digest("local:" + digest("editor"))
	receipt, err := w.store.Apply(vault.Operation{
		Kind: vault.OpKindCreate, FileKind: vault.KindNote, EntityID: "earlier", Path: "Shared/new.md", Text: "<b>",
		OpID: "mcp-" + digest(agent+":key"), DeviceID: "mcp-" + agent[:32], DeviceSequence: 1, EditedAt: time.Now(),
		RequestHash: digest(`["create_note",{"expectedRevision":0,"idempotencyKey":"key","path":"Shared/new.md","text":"\u003cb\u003e"}]` + "\n"),
	})
	if err != nil {
		t.Fatal(err)
	}
	again := call(t, w.client(t, "editor"), "create_note", createArgs{change{0, "key"}, "Shared/new.md", "<b>"}, "")
	if again["id"] != receipt.ID {
		t.Fatalf("got %v, want the first receipt %+v", again, receipt)
	}
}
