package vault

import (
	"encoding/json"
	"testing"
	"time"
)

// The JSON of an operation is part of the digest that recognizes one sent
// again, so an update of Folio must not change it.
func TestOperationJSON(t *testing.T) {
	op := Operation{
		OpID: "op", DeviceID: "phone", DeviceSequence: 2, EntityID: "n", Kind: OpKindEdit, BaseRevision: 3,
		EditedAt: time.Date(2026, 5, 4, 3, 2, 1, 0, time.UTC), Text: "text",
		Source: SourceGit, Strict: true, RestrictedFolder: "Work", RequestHash: "hash", Data: []byte("data"),
	}
	got, err := json.Marshal(op)
	if want := `{"opId":"op","deviceId":"phone","deviceSequence":2,"entityId":"n","kind":"edit","baseRevision":3,"editedAt":"2026-05-04T03:02:01Z","text":"text"}`; err != nil || string(got) != want {
		t.Fatalf("%s %v", got, err)
	}
}

func TestClientCannotSetAdapterFields(t *testing.T) {
	var op Operation
	err := json.Unmarshal([]byte(`{"opId":"op","Source":"git","requestHash":"x","Strict":true,"data":"YQ==","Adapter":{"Strict":true}}`), &op)
	if err != nil || op.OpID != "op" || op.Source != "" || op.RequestHash != "" || op.Strict || op.Data != nil {
		t.Fatalf("%+v %v", op, err)
	}
}

// The assistant saw the text in an open editor, which nobody has saved as a revision.
func TestEditOfTextThatWasNeverSaved(t *testing.T) {
	s := testStore(t, t.TempDir())
	saved := create(t, s, "n", "Note.md", "One.\n\nTwo.\n\nThree.\n")
	seen := "One.\n\nTwo, in the editor.\n\nThree.\n"
	o := op("n", OpKindEdit, "assistant", 8, saved.Entry.Revision)
	o.BaseText, o.Text = &seen, "One.\n\nTwo, in the editor.\n\nThree, by the assistant.\n"
	if _, err := s.Apply(o); err == nil {
		t.Fatal("a client may not bring a base of its own")
	}
	o.OwnBase = true
	apply(t, s, o)
	// Then the browser sends what the owner had typed.
	typed := op("n", OpKindEdit, "A", 9, saved.Entry.Revision)
	typed.Text = seen
	apply(t, s, typed)
	doc, err := s.Read("n")
	if want := "One.\n\nTwo, in the editor.\n\nThree, by the assistant.\n"; err != nil || doc.Text != want {
		t.Fatalf("%q %v", doc.Text, err)
	}
}
