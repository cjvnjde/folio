package bridge

import (
	"slices"
	"testing"

	"folio/internal/vault"
)

func TestAgentsChangeSpelling(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	operator := w.client(t, "operator")

	note := call(t, editor, "create_note", changing(0, "note", fields{"path": "Shared/glossary.md", "text": "Folio terms"}), "")
	id, revision := note["id"].(string), note["revision"]

	stateList := func() []string {
		t.Helper()
		page, err := w.store.StateAfter(vault.NoState)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, one := range page.State {
			val := "gone"
			if one.Value != nil {
				val = *one.Value
			}
			out = append(out, one.Name+":"+one.Entry+"="+val)
		}
		return out
	}

	// Per-note spell check off, then back on. Markdown stays untouched.
	out := call(t, editor, "set_spelling", changing(revision, "off", fields{"id": id, "enabled": false}), "")
	if out["enabled"] != false || out["scope"] != "note" || out["revision"] != revision {
		t.Fatalf("unexpected result: %v", out)
	}
	if got := stateList(); !slices.Equal(got, []string{"spelling:" + id + "=false"}) {
		t.Errorf("state after note off: %q", got)
	}
	if doc, err := w.store.Read(id); err != nil || doc.Text != "Folio terms" {
		t.Errorf("note text changed: %q %v", doc.Text, err)
	}

	out = call(t, editor, "set_spelling", changing(revision, "on", fields{"id": id, "enabled": true}), "")
	if out["enabled"] != true || out["scope"] != "note" {
		t.Fatalf("unexpected result: %v", out)
	}
	if got := stateList(); len(got) != 0 {
		t.Errorf("state after note on: %q", got)
	}

	// Folder-restricted grant cannot change global spell check, nor a note outside its folder.
	call(t, editor, "set_spelling", changing(0, "global-denied", fields{"enabled": false}), "insufficient_scope")
	hidden := w.entries["Shared2/hidden.md"]
	call(t, editor, "set_spelling", changing(hidden.Revision, "outside", fields{"id": hidden.ID, "enabled": false}), "not_found")

	// Reader cannot change spell check.
	call(t, w.client(t, "reader"), "set_spelling", changing(revision, "reader", fields{"id": id, "enabled": false}), "insufficient_scope")

	// Stale revision is rejected.
	call(t, editor, "set_spelling", changing(99, "stale", fields{"id": id, "enabled": false}), "stale_revision")

	// Non-note entry is rejected.
	folder := call(t, editor, "create_folder", changing(0, "dir", fields{"path": "Shared/sub"}), "")
	call(t, editor, "set_spelling", changing(folder["revision"], "dir-spell", fields{"id": folder["id"], "enabled": false}), "invalid_arguments")

	// Unrestricted grant can change global spell check.
	out = call(t, operator, "set_spelling", changing(0, "global-off", fields{"enabled": false}), "")
	if out["enabled"] != false || out["scope"] != "global" {
		t.Fatalf("unexpected global result: %v", out)
	}
	if got := stateList(); !slices.Equal(got, []string{"prefs.spelling:=false"}) {
		t.Errorf("state after global off: %q", got)
	}

	out = call(t, operator, "set_spelling", changing(0, "global-on", fields{"enabled": true}), "")
	if out["enabled"] != true || out["scope"] != "global" {
		t.Fatalf("unexpected global result: %v", out)
	}
	if got := stateList(); !slices.Equal(got, []string{"prefs.spelling:=true"}) {
		t.Errorf("state after global on: %q", got)
	}
}
