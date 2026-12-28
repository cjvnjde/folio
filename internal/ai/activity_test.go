package ai

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"

	"folio/internal/tools"
	"folio/internal/vault"
)

func TestActivityOfAnAnswer(t *testing.T) {
	search := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"results":[{"title":"Ten","url":"https://example.org"},{"title":"More","url":"https://example.org/2"}]}`))
	}))
	defer search.Close()
	s, store, mux := fixture(t, script(t,
		`search {"query":"two"}`,
		`web_search {"query":"slow films"}`,
		// Folio opens no page in its own network.
		failing(`open_url {"url":"http://127.0.0.1/list"}`),
		failing(`open_url {"url":"http://127.0.0.1/list","offset":4}`),
		`read {"id":"main"}`,
		failing(`patch_note {"id":"Main.md","edits":[{"expectedText":"gone","replacement":"x"}]}`),
		`patch_note {"id":"main","edits":[{"expectedText":"two","replacement":"three"}]}`,
		`create_note {"path":"Films.md","text":"Ten"}`,
	))
	s.web = tools.NewWebAccess(tools.WebConfig{SearchURL: search.URL})
	_, final := runEvents(t, mux, snapshot("a", "one two"))
	want := []Activity{
		{Kind: ActivityKindSearch, Text: "Searched for", Query: "two", Note: "1 result"},
		{Kind: ActivityKindSearch, Text: "Searched the web for", Query: "slow films", Note: "2 results"},
		{Kind: ActivityKindWeb, Text: "Read", URL: "http://127.0.0.1/list", Note: "Failed"},
		{Kind: ActivityKindRead, Text: "Read", Path: "Main.md"},
		{Kind: ActivityKindWrite, Text: "Edited", Path: "Main.md", Changes: []TextChange{{"one two", "one three"}}},
		{Kind: ActivityKindWrite, Text: "Created", Path: "Films.md"},
	}
	if !reflect.DeepEqual(final.Activity, want) {
		t.Errorf("%+v", final.Activity)
	}
	events := string(call(t, mux, "GET", "/api/ai/runs/a/events", nil, 200))
	if n := strings.Count(events, `"did":`); n != len(want) {
		t.Errorf("told %d times: %s", n, events)
	}
	restarted(t, s, store)
	if got := messagesOf(t, mux)[1].Activity; !reflect.DeepEqual(got, want) {
		t.Errorf("%+v", got)
	}
}

// The owner can compare every file whose text an answer changed, not only the open note.
func TestChangesOfEveryFile(t *testing.T) {
	s, store, mux := fixture(t, script(t,
		`create_note {"path":"New.md","text":"Fresh"}`,
		`patch_note {"id":"New.md","edits":[{"expectedText":"Fresh","replacement":"Fresher"}]}`,
		`guide {"topic":"comments"}`,
		`create_thread {"id":"Other.md","quote":"attached","text":"Why?"}`,
		`patch_note {"id":"Other.md","edits":[{"expectedText":"attached","replacement":"second"}]}`,
		`move_entry {"id":"Other.md","path":"Moved.md"}`,
		`patch_note {"id":"Moved.md","edits":[{"expectedText":"second","replacement":"third"}]}`,
		`patch_note {"id":"main","edits":[{"expectedText":"two","replacement":"three"}]}`,
		`patch_note {"id":"main","edits":[{"expectedText":"three","replacement":"two"}]}`,
	))
	q := snapshot("a", "one two")
	q.ConversationID = "chat"
	if _, e := runEvents(t, mux, q); e.Error != "" {
		t.Fatal(e.Error)
	}
	changed := func() map[string][]TextChange {
		found := map[string][]TextChange{}
		for _, one := range messagesOf(t, mux)[1].Activity {
			if one.Changes != nil {
				found[one.Text+" "+one.Path] = one.Changes
			}
		}
		return found
	}
	if got := changed(); len(got) != 0 {
		t.Errorf("nothing is made yet: %+v", got)
	}
	restarted(t, s, store)
	other, err := store.Read("other")
	if err != nil {
		t.Fatal(err)
	}
	if got := changed(); len(got) != 1 || len(got["Edited Other.md"]) != 1 || !strings.HasPrefix(other.Text, got["Edited Other.md"][0].After) {
		t.Errorf("%+v, and the note is %q", got, other.Text)
	}
}

func TestComparesWholeLines(t *testing.T) {
	const saved = "# A\n\nOne two three.\nFour.\n\nFive\n\nSix"
	d := newDraft(vault.Document{Text: saved})
	change := func(old, text string) {
		at := strings.Index(d.Text, old)
		d.apply([]tools.Edit{{Span: tools.Span{From: at, To: at + len(old)}, Text: text}})
	}
	if got := d.compared(); got != nil {
		t.Errorf("%+v", got)
	}
	change("two", "2")
	change("One", "1")
	change("Four", "4")
	change("Six", "Six\n\nSeven")
	want := []TextChange{{"One two three.\nFour.", "1 2 three.\n4."}, {"Six", "Six\n\nSeven"}}
	if got := d.compared(); !reflect.DeepEqual(got, want) {
		t.Errorf("%q", got)
	}
	change("Five\n\n", "")
	if got := d.compared(); len(got) != 2 || got[1] != (TextChange{"Five\n\nSix", "Six\n\nSeven"}) {
		t.Errorf("%q", got)
	}
}

// Answers from before the activity had the changes keep them apart.
func TestChangesOfOlderAnswers(t *testing.T) {
	const edits = `[{"from":4,"to":7,"expected":"two","replacement":"three"}]`
	want := []TextChange{{"two", "three"}}
	wrote := Activity{Kind: ActivityKindWrite, Text: "Edited", Path: "Main.md"}
	got, err := withEdits([]Activity{wrote, {Kind: ActivityKindRead, Text: "Read"}}, edits, "Main.md")
	if err != nil || len(got) != 2 || !reflect.DeepEqual(got[0].Changes, want) {
		t.Errorf("%+v %v", got, err)
	}
	got, err = withEdits([]Activity{wrote}, edits, "Renamed.md")
	if err != nil || len(got) != 2 || got[0].Changes != nil || got[1].Text != "Edited this note" || !reflect.DeepEqual(got[1].Changes, want) {
		t.Errorf("%+v %v", got, err)
	}
	if got, err = withEdits([]Activity{wrote}, "[]", "Main.md"); err != nil || len(got) != 1 || got[0].Changes != nil {
		t.Errorf("%+v %v", got, err)
	}
}

// A tool that nobody gave a wording would be missing in the list.
func TestEveryToolHasAWording(t *testing.T) {
	for _, tool := range append(slices.Clone(tools.Shared), resizeBlock) {
		if tool.Did == "" && !slices.Contains([]string{"guide", "fill_template"}, tool.Name) {
			t.Error(tool.Name)
		}
	}
}
