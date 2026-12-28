package ai

import (
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/links"
	"folio/internal/vault"
)

// foldedIn names the sections of a text that are turned, and with a minus those that are not.
func foldedIn(text string, folds []vault.Fold) []string {
	var titles []string
	for _, s := range links.Sections(text) {
		for _, one := range folds {
			if one.Section == s.Key {
				titles = append(titles, map[bool]string{true: "+", false: "-"}[one.Turned]+s.Title)
			}
		}
	}
	return titles
}

// foldRequest has a word that brings the topic with fold_sections.
func foldRequest(id, text string) RunRequest {
	q := snapshot(id, text)
	q.Prompt = "Collapse the sections"
	return q
}

func TestCollapsingIsForTheBrowser(t *testing.T) {
	const text = "# One\n\na\n\n# Two\n\nb\n"
	_, _, mux := fixture(t, script(t,
		`fold_sections {"id":"Main.md","state":"collapsed"}`,
		`fold_sections {"id":"Main.md","state":"open","sections":["Two"]}`,
		`create_note {"path":"New.md","text":"# Three\n\nc\n"}`,
		`fold_sections {"id":"New.md","state":"collapsed"}`,
		`move_entry {"id":"New.md","path":"Newer.md"}`,
		`create_note {"path":"Gone.md","text":"# Four\n\nd\n"}`,
		`fold_sections {"id":"Gone.md","state":"collapsed"}`,
		`trash {"id":"Gone.md"}`,
		failing(`fold_sections {"id":"Main.md","state":"open","sections":["Three"]}`),
	))
	_, final := runEvents(t, mux, foldRequest("folds", text))
	if final.Error != "" {
		t.Fatal(final.Error)
	}
	var got []string
	for _, a := range final.Actions {
		if a.Kind == ChangeKindFold {
			of := map[string]string{"Main.md": text, "Newer.md": "# Three\n\nc\n"}[a.Path]
			got = append(got, a.Path+" "+strings.Join(foldedIn(of, a.Folds), " "))
			if (a.Entry == nil) != (a.Path == "Newer.md") {
				t.Errorf("%+v", a)
			}
		}
	}
	slices.Sort(got)
	if want := []string{"Main.md +One -Two", "Newer.md +Three"}; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
	if last := final.Actions[len(final.Actions)-1]; last.Kind != ChangeKindFold {
		t.Errorf("%s comes after it", last.Kind)
	}
}

func TestCollapsingWithoutABrowser(t *testing.T) {
	s, store, mux := fixture(t, script(t,
		`patch_note {"id":"Main.md","edits":[{"expectedText":"one two","replacement":"# One\n\ntwo"}]}`,
		`fold_sections {"id":"Main.md","state":"collapsed"}`,
		`create_note {"path":"New.md","text":"# Three\n\nc\n"}`,
		`fold_sections {"id":"New.md","state":"collapsed"}`,
	))
	s.takeTimeout = time.Millisecond
	_, final := runEvents(t, mux, foldRequest("alone", "one two"))
	if final.Error != "" {
		t.Fatal(final.Error)
	}
	eventually(t, "nothing was saved", func() bool { return outcomes(t, s, "alone") != outcomePending })
	if got := outcomes(t, s, "alone"); got != OutcomeApplied {
		t.Fatal(got)
	}
	for _, path := range []string{"Main.md", "New.md"} {
		doc := read(t, store, path)
		turned, err := store.Folds(doc.ID)
		if sections := links.Sections(doc.Text); err != nil || len(sections) != 1 || !turned[sections[0].Key] {
			t.Errorf("%s: %v %v", path, turned, err)
		}
	}
}

func TestOnlyTheChatCollapses(t *testing.T) {
	var offered []string
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		for _, tool := range in.Tools {
			offered = append(offered, tool.Function.Name)
		}
		sendChunks(w, "Done.")
	})
	comment(t, store, vault.Thread{ID: "passage", From: 4, To: 7, Quote: "two", Messages: []vault.Message{{ID: "1", Author: "user", Text: "Collapse it"}}})
	q := foldRequest("comment", "one two")
	q.BaseRevision = 2
	q.ThreadID, q.ConversationID = "passage", ""
	q.Selection = &Selection{From: 4, To: 7, Quote: "two"}
	if _, final := runEvents(t, mux, q); final.Error != "" {
		t.Fatal(final.Error)
	}
	if len(offered) == 0 || slices.Contains(offered, "fold_sections") {
		t.Errorf("%q", offered)
	}
}
