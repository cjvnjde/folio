package ai

import (
	"net/http"
	"slices"
	"testing"

	"folio/internal/vault"
)

func TestAssistantChangesSpelling(t *testing.T) {
	round := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		round++
		switch round {
		case 1:
			sendTool(w, "1", "set_spelling", `{"id":"Main.md","enabled":false}`)
		case 2:
			sendTool(w, "2", "set_spelling", `{"enabled":false}`)
		case 3:
			sendTool(w, "3", "control_app", `{"noteSpelling":false}`)
		default:
			sendChunks(w, "Done.")
		}
	})
	doc, err := store.Read("main")
	if err != nil {
		t.Fatal(err)
	}
	q := snapshot("spell", doc.Text)
	q.DocumentID = doc.ID
	_, final := runEvents(t, mux, q)
	if final.Error != "" {
		t.Fatal(final.Error)
	}

	// Expect two spelling actions: global ("") and per-note ("Main.md").
	var kinds []string
	for _, a := range final.Actions {
		if a.Kind != ChangeKindSpelling || a.Spelling == nil {
			t.Fatalf("unexpected action: %+v", a)
		}
		if a.Path == "" {
			kinds = append(kinds, "global")
		} else {
			kinds = append(kinds, a.Path)
		}
		if *a.Spelling != false {
			t.Errorf("expected spelling=false, got true for %q", a.Path)
		}
	}
	if !slices.Equal(kinds, []string{"global", "Main.md"}) {
		t.Fatalf("got actions %q, want [global Main.md]", kinds)
	}
	if len(final.UI) != 1 || final.UI[0].NoteSpelling == nil || *final.UI[0].NoteSpelling != false || final.UI[0].Path != "Main.md" {
		t.Fatalf("unexpected UI actions: %+v", final.UI)
	}

	// Verify server-side fallback (saveSpelling) persists both to folio_state without altering Markdown.
	if err := s.saveSpelling(change{Kind: ChangeKindSpelling, Op: vault.Operation{EntityID: doc.ID}, Path: doc.Path, Spelling: new(false)}); err != nil {
		t.Fatal(err)
	}
	if err := s.saveSpelling(change{Kind: ChangeKindSpelling, Spelling: new(false)}); err != nil {
		t.Fatal(err)
	}
	page, err := store.StateAfter(vault.NoState)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, one := range page.State {
		val := "gone"
		if one.Value != nil {
			val = *one.Value
		}
		got = append(got, one.Name+":"+one.Entry+"="+val)
	}
	slices.Sort(got)
	if !slices.Equal(got, []string{"prefs.spelling:=false", "spelling:" + doc.ID + "=false"}) {
		t.Errorf("unexpected folio_state: %q", got)
	}
	if after, err := store.Read(doc.ID); err != nil || after.Text != doc.Text {
		t.Errorf("note text changed: %q %v", after.Text, err)
	}
}
