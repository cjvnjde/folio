package ai

import (
	"encoding/json/v2"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
)

// restarted is the service as the next start of the server has it.
func restarted(t *testing.T, s *Service, store *vault.Store) (*Service, http.Handler) {
	t.Helper()
	s.Close()
	next, err := New(settingsFor(s.Config().Endpoint), store)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(next.Close)
	next.servers, next.sandbox, next.web, next.pause, next.remark, next.warm = s.servers, s.sandbox, s.web, s.pause, s.remark, s.warm
	if err := next.Resume(); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	next.Register(mux)
	return next, mux
}

// followed reads the events of a run that is there already.
func followed(t *testing.T, mux http.Handler, id string) (final RunEvent) {
	t.Helper()
	raw := string(call(t, mux, "GET", "/api/ai/runs/"+id+"/events", nil, 200))
	for line := range strings.SplitSeq(raw, "\n") {
		if data, ok := strings.CutPrefix(line, "data: "); ok {
			final = RunEvent{}
			if err := json.Unmarshal([]byte(data), &final); err != nil {
				t.Fatal(err)
			}
		}
	}
	if !final.Done {
		t.Fatalf("no end: %s", raw)
	}
	return final
}

func runs(t *testing.T, mux http.Handler) (list []RunInfo) {
	t.Helper()
	if err := json.Unmarshal(call(t, mux, "GET", "/api/ai/runs", nil, 200), &list); err != nil {
		t.Fatal(err)
	}
	return list
}

func TestARunGoesOnAfterARestart(t *testing.T) {
	var asked atomic.Int32
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch n := asked.Add(1); n {
		case 1:
			first, second := toolCall{ID: "a", Type: "function"}, toolCall{ID: "b", Type: "function"}
			first.Function.Name, first.Function.Arguments = "read", `{"id":"Extra.md"}`
			second.Function.Name, second.Function.Arguments = "create_note", `{"path":"New.md","text":"made"}`
			sendCalls(w, []toolCall{first, second})
		case 2:
			close(waiting)
			<-r.Context().Done()
		case 3:
			// It knows all that happened, and only the last answer is asked for again.
			var said []string
			for _, m := range in.Messages[2:] {
				said = append(said, m.Role+m.Content)
			}
			if text := strings.Join(said, "\n"); len(said) != 3 || !strings.Contains(text, "explicit reference") || !strings.Contains(text, `"path":"New.md"`) {
				t.Errorf("lost steps: %s", text)
			}
			sendTool(w, "c", "patch_note", `{"id":"New.md","edits":[{"expectedText":"made","replacement":"made twice"}],"finalReply":"Done."}`)
		default:
			t.Error("asked again")
		}
	})
	q := snapshot("long", "one two")
	q.Open = &OpenFile{ID: "extra"}
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	<-waiting
	if list := runs(t, mux); len(list) != 1 || list[0].ID != "long" || list[0].DocumentID != "main" || list[0].ConversationID != "long" || list[0].Prompt != "Explain" || list[0].Open == nil || list[0].Open.ID != "extra" || list[0].Error != "" {
		t.Fatalf("%+v", list)
	}
	// What a run reads can be gone later. It has it already.
	if _, err := store.Apply(vault.Operation{Kind: "trash", OpID: "gone", EntityID: "extra", DeviceID: "test", DeviceSequence: 9, BaseRevision: 1}); err != nil {
		t.Fatal(err)
	}
	next, fresh := restarted(t, s, store)
	final := followed(t, fresh, "long")
	if final.Reply != "Done." || len(final.Actions) != 1 || final.Actions[0].Text == nil || *final.Actions[0].Text != "made twice" {
		t.Fatalf("%+v", final)
	}
	if list := runs(t, fresh); len(list) != 0 {
		t.Fatalf("%+v", list)
	}
	var steps int
	if err := next.db.QueryRow(`SELECT count(*) FROM ai_steps`).Scan(&steps); err != nil || steps != 0 {
		t.Fatal(steps, err)
	}
}

func TestARunThatCannotGoOn(t *testing.T) {
	var asked atomic.Int32
	waiting := make(chan struct{}, 9)
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if asked.Add(1) == 1 {
			sendTool(w, "a", "create_note", `{"path":"New.md","text":"made"}`)
			return
		}
		waiting <- struct{}{}
		<-r.Context().Done()
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("changed", "one two"), 200)
	<-waiting
	s.Close()
	addNotes(t, store, map[string]string{"New.md": "of somebody else"})
	next, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "changed"); final.Error != errChanged.Error() {
		t.Fatalf("%+v", final)
	}
	// The error waits for a browser that shows it.
	if list := runs(t, fresh); len(list) != 1 || list[0].Error != errChanged.Error() {
		t.Fatalf("%+v", list)
	}
	call(t, fresh, "DELETE", "/api/ai/runs/changed", nil, 204)
	if list := runs(t, fresh); len(list) != 0 {
		t.Fatalf("%+v", list)
	}

	// It goes on however often the server is updated, but does not end it again and again.
	call(t, fresh, "POST", "/api/ai/runs", snapshot("crashing", "one two"), 200)
	for range maxAttempts + 1 {
		<-waiting
		next, fresh = restarted(t, next, store)
		if list := runs(t, fresh); list[0].Error != "" {
			t.Fatal(list[0].Error)
		}
	}
	for range maxAttempts {
		<-waiting
		next.Close()
		if _, err := next.db.Exec(`UPDATE ai_runs SET attempts=attempts+1`); err != nil {
			t.Fatal(err)
		}
		next, fresh = restarted(t, next, store)
		if runs(t, fresh)[0].Error != "" {
			break
		}
	}
	if list := runs(t, fresh); len(list) != 1 || list[0].Error != errCrashed.Error() {
		t.Fatalf("%+v", list)
	}
}

func TestAStoppedRunLeavesNothing(t *testing.T) {
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		close(waiting)
		<-r.Context().Done()
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("stopped", "one two"), 200)
	<-waiting
	call(t, mux, "DELETE", "/api/ai/runs/stopped", nil, 204)
	followed(t, mux, "stopped")
	_, fresh := restarted(t, s, store)
	if list := runs(t, fresh); len(list) != 0 {
		t.Fatalf("%+v", list)
	}
}

func TestARunStopsWithoutItsNote(t *testing.T) {
	s, store, mux := fixture(t, script(t, colorQuestion))
	call(t, mux, "POST", "/api/ai/runs", snapshot("open", "one two"), 200)
	asked(t, s, "open")
	if err := trash(store, "main"); err != nil {
		t.Fatal(err)
	}
	if list := runs(t, mux); len(list) != 1 {
		t.Error("a note in the trash can come back")
	}
	if err := store.ClearTrash(); err != nil {
		t.Fatal(err)
	}
	eventually(t, "it goes on", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return len(s.active) == 0
	})
}

// A run that failed keeps its request, which has the whole note, and its steps. None of
// that outlives the note, or the week that the owner has to let it go on.
func TestWhatAFailedRunKeepsGoesAway(t *testing.T) {
	asked := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
		if asked++; asked%2 == 1 {
			sendTool(w, "a", "read", `{"id":"Extra.md"}`)
			return
		}
		http.Error(w, "no", http.StatusPaymentRequired)
	})
	left := func() (n int) {
		t.Helper()
		if err := s.db.QueryRow(`SELECT (SELECT count(*) FROM ai_runs)+(SELECT count(*) FROM ai_steps)`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	fail := func(id string) {
		t.Helper()
		if _, final := runEvents(t, mux, snapshot(id, "one two")); final.Error == "" {
			t.Fatalf("%+v", final)
		}
	}
	fail("old")
	if left() != 2 {
		t.Fatal("wanted the run and its step, got", left())
	}
	if _, err := s.db.Exec(`UPDATE ai_runs SET started=?`, time.Now().Add(-keptFailures-time.Hour).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	fail("new")
	if list := runs(t, mux); len(list) != 1 || list[0].ID != "new" || left() != 2 {
		t.Errorf("%d rows, %+v", left(), list)
	}
	if err := trash(store, "main"); err != nil {
		t.Fatal(err)
	}
	if left() != 2 {
		t.Error("a note in the trash can come back")
	}
	if err := store.ClearTrash(); err != nil || left() != 0 {
		t.Error("the text of the note is still there:", left(), err)
	}
}

// A call that another server got is not repeated, because it can have changed
// something there.
func TestACallToAServerIsMadeOnce(t *testing.T) {
	var asked atomic.Int32
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch asked.Add(1) {
		case 1:
			sendTool(w, "a", "Tracker__list_issues", `{}`)
		case 2:
			close(waiting)
			<-r.Context().Done()
		default:
			sendChunks(w, "Two issues.")
		}
	})
	tr := withTracker(t, s)
	call(t, mux, "POST", "/api/ai/runs", mentioning("once", "Tracker"), 200)
	<-waiting
	_, before := tr.seen()
	_, fresh := restarted(t, s, store)
	final := followed(t, fresh, "once")
	if _, after := tr.seen(); after != before || len(final.Activity) != 1 || final.Activity[0].Server.Status != CallStatusDone || final.Reply != "Two issues." {
		t.Fatalf("%s, then %s: %+v", before, after, final)
	}
}

// Nor is any other call of the same step, not even after another restart. A search
// costs money, and could find something else now.
func TestAStepWithSeveralCallsIsDoneOnce(t *testing.T) {
	var asked, searched atomic.Int32
	waiting := make(chan struct{}, 1)
	search := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		searched.Add(1)
		io.WriteString(w, `{"results":[{"title":"Ten slow films","url":"https://films.example/slow","content":"Slow."}]}`)
	}))
	defer search.Close()
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if asked.Add(1) == 1 {
			var calls []toolCall
			for i, one := range [][2]string{{"web_search", `{"query":"a"}`}, {"Tracker__close_issue", `{}`}, {"web_search", `{"query":"b"}`}, {"Tracker__close_issue", `{"n":2}`}} {
				call := toolCall{ID: string(rune('a' + i)), Type: "function"}
				call.Function.Name, call.Function.Arguments = one[0], one[1]
				calls = append(calls, call)
			}
			sendCalls(w, calls)
			return
		}
		if asked.Load() <= 3 {
			waiting <- struct{}{}
			<-r.Context().Done()
			return
		}
		sendChunks(w, "Done.")
	})
	s.web = tools.NewWebAccess(tools.WebConfig{SearchURL: search.URL})
	tr := withTracker(t, s)
	call(t, mux, "POST", "/api/ai/runs", mentioning("several", "Tracker"), 200)
	<-waiting
	_, before := tr.seen()
	next, _ := restarted(t, s, store)
	<-waiting
	_, fresh := restarted(t, next, store)
	final := followed(t, fresh, "several")
	if _, after := tr.seen(); after != before || strings.Count(before, "\n") != 1 || searched.Load() != 2 {
		t.Errorf("called %q, then %q, and searched %d times", before, after, searched.Load())
	}
	if final.Reply != "Done." || len(final.Activity) != 4 {
		t.Errorf("%+v", final)
	}
}

// The tools of a server that the model opened are there again.
func TestAnOpenServerIsOpenAfterARestart(t *testing.T) {
	var asked atomic.Int32
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch asked.Add(1) {
		case 1:
			sendTool(w, "a", "open_server", `{"name":"Tracker"}`)
		case 2:
			close(waiting)
			<-r.Context().Done()
		case 3:
			if !in.offers("Tracker__create_issue") {
				t.Error("the tools are gone")
			}
			sendTool(w, "b", "Tracker__create_issue", `{}`)
		default:
			sendChunks(w, "Done.")
		}
	})
	tr := withTracker(t, s)
	call(t, mux, "POST", "/api/ai/runs", snapshot("open", "one two"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "open"); final.Reply != "Done." {
		t.Fatalf("%+v", final)
	}
	if _, calls := tr.seen(); calls != "create_issue{}" {
		t.Error(calls)
	}
}

// eventually waits for something that the server does on its own.
func eventually(t *testing.T, what string, done func() bool) {
	t.Helper()
	for start := time.Now(); time.Since(start) < 5*time.Second; time.Sleep(5 * time.Millisecond) {
		if done() {
			return
		}
	}
	t.Fatal(what)
}

func outcomes(t *testing.T, s *Service, id string) Outcome {
	t.Helper()
	outcome, err := s.outcomeOf(id)
	if err != nil {
		t.Fatal(err)
	}
	return outcome
}

func read(t *testing.T, store *vault.Store, path string) vault.Document {
	t.Helper()
	tree, _ := store.Tree()
	at := slices.IndexFunc(tree, func(e vault.Entry) bool { return e.Path == path && !e.Deleted })
	if at < 0 {
		return vault.Document{}
	}
	doc, err := store.Read(tree[at].ID)
	if err != nil {
		t.Fatal(path, err)
	}
	return doc
}

func decode(t *testing.T, data []byte, v any) {
	t.Helper()
	if err := json.Unmarshal(data, v); err != nil {
		t.Fatal(err, string(data))
	}
}

// The text of the page that is open is in the request, whatever the chat belongs to.
func TestARunGoesWithThePageThatWasOpen(t *testing.T) {
	const words = "only on this page"
	gone := func(t *testing.T, store *vault.Store) {
		if err := trash(store, "Page-md"); err != nil {
			t.Fatal(err)
		}
		if err := store.ClearTrash(); err != nil {
			t.Fatal(err)
		}
	}
	ask := func(chatOf string) RunRequest {
		q := snapshot("open", words)
		q.DocumentID, q.PageID, q.ConversationID = chatOf, "Page-md", "chat"
		return q
	}
	for name, chatOf := range map[string]string{"another note": "main", "no note": ""} {
		t.Run("failed in a chat of "+name, func(t *testing.T) {
			s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
				http.Error(w, `{"error":{"message":"bad request"}}`, 400)
			})
			addNotes(t, store, map[string]string{"Page.md": words})
			left := func() (rows int) {
				if err := s.db.QueryRow(`SELECT count(*) FROM ai_runs WHERE instr(CAST(request AS TEXT),?)>0`, words).Scan(&rows); err != nil {
					t.Fatal(err)
				}
				return rows
			}
			if _, e := runEvents(t, mux, ask(chatOf)); e.Error == "" || left() != 1 {
				t.Fatalf("%d rows, %+v", left(), e)
			}
			if gone(t, store); left() != 0 {
				t.Error("the text of the page is still there")
			}
		})
		t.Run("working in a chat of "+name, func(t *testing.T) {
			entered, stopped := make(chan struct{}), make(chan struct{})
			_, store, mux := fixture(t, func(_ http.ResponseWriter, r *http.Request, _ providerInput) {
				close(entered)
				<-r.Context().Done()
				close(stopped)
			})
			addNotes(t, store, map[string]string{"Page.md": words})
			call(t, mux, "POST", "/api/ai/runs", ask(chatOf), 200)
			<-entered
			gone(t, store)
			select {
			case <-stopped:
			case <-time.After(5 * time.Second):
				t.Error("the run goes on")
			}
		})
	}
}
