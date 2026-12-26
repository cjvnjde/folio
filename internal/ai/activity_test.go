package ai

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"

	"folio/internal/tools"
)

func TestActivityOfAnAnswer(t *testing.T) {
	search := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"results":[{"title":"Ten","url":"https://example.org"},{"title":"More","url":"https://example.org/2"}]}`))
	}))
	defer search.Close()
	s, store, mux := fixture(t, script(
		`search {"query":"two"}`,
		`web_search {"query":"slow films"}`,
		// Folio opens no page in its own network.
		`open_url {"url":"http://127.0.0.1/list"}`,
		`open_url {"url":"http://127.0.0.1/list","offset":4}`,
		`read {"id":"main"}`,
		`patch_note {"id":"Main.md","edits":[{"expectedText":"gone","replacement":"x"}]}`,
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
		{Kind: ActivityKindWrite, Text: "Edited", Path: "Main.md"},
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

// A tool that nobody gave a wording would be missing in the list.
func TestEveryToolHasAWording(t *testing.T) {
	for _, tool := range append(slices.Clone(tools.Shared), resizeBlock) {
		if tool.Did == "" && !slices.Contains([]string{"guide", "fill_template"}, tool.Name) {
			t.Error(tool.Name)
		}
	}
}
