package ai

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/tools"
)

// withRoles gives the models of the fixture their roles.
func withRoles(s *Service) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.config.Advanced, s.config.Cheap = ModelChoice{"other-model", "high"}, ModelChoice{Model: "fast"}
}

func isHelper(in providerInput) bool {
	return strings.HasPrefix(in.Messages[0].Content, "You are a helper")
}

func TestHelpersWorkSideBySide(t *testing.T) {
	var together sync.WaitGroup
	together.Add(2)
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		if isHelper(in) {
			if in.Model != "fast" {
				t.Errorf("helped by %s", in.Model)
			}
			for _, name := range []string{"patch_note", "write_note", "trash", "ask_helpers", "ask_advanced", "guide", "remember", "make_picture"} {
				if in.offers(name) {
					t.Errorf("a helper has %s", name)
				}
			}
			if strings.Contains(in.Messages[1].Content, "one two") {
				t.Error("a helper got the page")
			}
			if last.Role == "user" {
				// Both are here at the same time.
				together.Done()
				together.Wait()
				sendTool(w, "1", "read", `{"id":"`+in.Instruction+`"}`)
				return
			}
			sendChunks(w, "Report on ", in.Instruction, ": ", fmt.Sprint(strings.Contains(last.Content, strings.TrimSuffix(in.Instruction, ".md")+" is here")))
			return
		}
		switch {
		case last.Role == "user":
			if !in.offers("ask_helpers") || !in.offers("ask_advanced") {
				t.Error("no helpers")
			}
			sendTool(w, "h", "ask_helpers", `{"tasks":[{"title":"a","task":"Alpha.md"},{"title":"b","task":"Beta.md"}]}`)
		case !strings.Contains(last.Content, `{"task":1,"report":"Report on Alpha.md: true"},{"task":2,"report":"Report on Beta.md: true"}`):
			t.Errorf("reports: %s", last.Content)
			fallthrough
		default:
			sendChunks(w, "Both say so.")
		}
	})
	withRoles(s)
	addNotes(t, store, map[string]string{"Alpha.md": "Alpha is here", "Beta.md": "Beta is here"})
	_, e := runEvents(t, mux, snapshot("help", "one two"))
	if e.Error != "" || e.Reply != "Both say so." {
		t.Fatalf("%+v", e)
	}
	if len(e.Activity) != 2 || e.Activity[0].Kind != ActivityKindHelper || len(e.Activity[1].Did) != 1 || e.Activity[1].Did[0].Path != map[string]string{"a": "Alpha.md", "b": "Beta.md"}[e.Activity[1].Query] {
		t.Errorf("activity: %+v", e.Activity)
	}
	if len(e.Cost) != 2 || e.Cost[0].Role != ModelRoleDefault || e.Cost[0].Calls != 2 || e.Cost[1].Role != ModelRoleCheap || e.Cost[1].Model != "fast" || e.Cost[1].Calls != 4 {
		t.Errorf("cost: %+v", e.Cost)
	}
}

func TestHelpersRunAlongsideWebTool(t *testing.T) {
	var helperCalls, adviserCalls atomic.Int32
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		if isHelper(in) {
			helperCalls.Add(1)
			sendChunks(w, "helper-done")
			return
		}
		if in.Model == "other-model" {
			adviserCalls.Add(1)
			sendChunks(w, "adviser-done")
			return
		}
		if last.Role == "user" {
			var h, a toolCall
			h.ID, h.Type = "h1", "function"
			h.Function.Name, h.Function.Arguments = askHelpers.Name, `{"tasks":[{"title":"a","task":"say done"}]}`
			a.ID, a.Type = "a1", "function"
			a.Function.Name, a.Function.Arguments = askAdvanced.Name, `{"question":"advise"}`
			sendCalls(w, []toolCall{h, a})
			return
		}
		sendChunks(w, last.Content)
	})
	withRoles(s)
	_, e := runEvents(t, mux, snapshot("both", "one two"))
	if e.Error != "" {
		t.Fatalf("unexpected error: %+v", e)
	}
	if helperCalls.Load() != 1 || adviserCalls.Load() != 1 {
		t.Fatalf("expected both ask_helpers and ask_advanced to execute, helper=%d adviser=%d reply=%q", helperCalls.Load(), adviserCalls.Load(), e.Reply)
	}
}

func TestAHelperThatFails(t *testing.T) {
	all := false
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		switch {
		case isHelper(in) && (all || in.Instruction == "bad"):
			w.WriteHeader(402)
		case isHelper(in):
			sendChunks(w, "Fine.")
		case last.Role == "user":
			sendTool(w, "h", "ask_helpers", `{"tasks":[{"title":"a","task":"good"},{"title":"b","task":"bad"}]}`)
		default:
			sendChunks(w, last.Content)
		}
	})
	withRoles(s)
	if _, e := runEvents(t, mux, snapshot("one", "one two")); !strings.Contains(e.Reply, `"report":"Fine."`) || !strings.Contains(e.Reply, `{"task":2,"problem":"The AI endpoint wants a payment`) {
		t.Errorf("%+v", e)
	}
	all = true
	if _, e := runEvents(t, mux, snapshot("all", "one two")); !strings.Contains(e.Reply, `"code":"failed"`) || !strings.Contains(e.Reply, "payment") {
		t.Errorf("%+v", e)
	}
}

// Helpers can work for a long time, so what is back must not be asked twice.
func TestHelpersAfterARestart(t *testing.T) {
	var asked [2]atomic.Int32
	hang := make(chan struct{})
	release := sync.OnceFunc(func() { close(hang) })
	defer release()
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		switch {
		case isHelper(in) && in.Instruction == "quick":
			asked[0].Add(1)
			sendChunks(w, "Quick one.")
		case isHelper(in):
			if asked[1].Add(1) == 1 {
				select {
				case <-hang:
				case <-r.Context().Done():
				}
				return
			}
			sendChunks(w, "Slow one.")
		case last.Role == "user":
			sendTool(w, "h", "ask_helpers", `{"tasks":[{"title":"a","task":"quick"},{"title":"b","task":"slow"}]}`)
		default:
			sendChunks(w, last.Content)
		}
	})
	withRoles(s)
	call(t, mux, "POST", "/api/ai/runs", snapshot("again", "one two"), 200)
	saved := func() (steps int) {
		if err := store.DB().QueryRow(`SELECT count(*) FROM ai_steps WHERE step LIKE '%Quick one.%'`).Scan(&steps); err != nil {
			t.Fatal(err)
		}
		return steps
	}
	for end := time.Now().Add(10 * time.Second); saved() == 0 || asked[1].Load() == 0; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the first report was not saved")
		}
	}
	_, mux = restarted(t, s, store)
	e := followed(t, mux, "again")
	if !strings.Contains(e.Reply, `{"task":1,"report":"Quick one."},{"task":2,"report":"Slow one."}`) {
		t.Errorf("%+v", e)
	}
	if asked[0].Load() != 1 || asked[1].Load() != 2 || len(e.Activity) != 2 {
		t.Errorf("asked %d and %d times: %+v", asked[0].Load(), asked[1].Load(), e.Activity)
	}
	calls := 0
	for _, line := range e.Cost {
		calls += line.Calls
	}
	if calls != 4 {
		t.Errorf("counted %d calls: %+v", calls, e.Cost)
	}
}

func TestAskingTheAdvancedModel(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		switch {
		case strings.HasPrefix(in.Messages[0].Content, "You advise"):
			if in.Model != "other-model" || in.ReasoningEffort == nil || *in.ReasoningEffort != "high" || in.Instruction != "Why?" {
				t.Errorf("%+v", in)
			}
			sendChunks(w, "Because.")
		case last.Role == "tool":
			sendChunks(w, last.Content)
		case !in.offers("ask_advanced"):
			sendChunks(w, "alone")
		default:
			sendTool(w, "a", "ask_advanced", `{"question":"Why?"}`)
		}
	})
	if _, e := runEvents(t, mux, snapshot("without", "one two")); e.Reply != "alone" {
		t.Errorf("%+v", e)
	}
	withRoles(s)
	_, e := runEvents(t, mux, snapshot("with", "one two"))
	if e.Reply != `{"advice":"Because."}` || len(e.Cost) != 2 || e.Cost[1].Role != ModelRoleAdvanced || len(e.Activity) != 1 || e.Activity[0].Text != askAdvanced.Did {
		t.Errorf("%+v", e)
	}
	// It has nobody stronger to ask.
	q := snapshot("itself", "one two")
	q.Model, q.ReasoningEffort = "other-model", "high"
	if _, e := runEvents(t, mux, q); e.Reply != "alone" {
		t.Errorf("%+v", e)
	}
}

func TestHelpersWithoutACheapModel(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch last := in.Messages[len(in.Messages)-1]; {
		case in.Model != "synthetic-model":
			t.Errorf("asked %s", in.Model)
		case isHelper(in):
			sendChunks(w, "Read.")
		case last.Role == "tool":
			sendChunks(w, "Done.")
		default:
			sendTool(w, "h", "ask_helpers", `{"tasks":[{"title":"a","task":"read"}]}`)
		}
	})
	_, e := runEvents(t, mux, snapshot("same", "one two"))
	if e.Reply != "Done." || len(e.Cost) != 1 || e.Cost[0].Calls != 3 {
		t.Errorf("%+v", e)
	}
}

func TestRolesOfModels(t *testing.T) {
	s, _, mux := providerFixture(t, func(http.ResponseWriter, *http.Request) {})
	choices := s.Config().ModelSettings
	for _, tc := range []struct {
		choice ModelChoice
		status int
	}{
		{ModelChoice{"other-model", "high"}, 200}, {ModelChoice{"fast", ""}, 200}, {ModelChoice{}, 200},
		{ModelChoice{"other-model", "low"}, 400}, {ModelChoice{"camera", ""}, 400}, {ModelChoice{"", "high"}, 400},
	} {
		choices.Advanced, choices.Cheap = tc.choice, ModelChoice{}
		call(t, mux, "PUT", "/api/ai/models", choices, tc.status)
		choices.Advanced, choices.Cheap = ModelChoice{}, tc.choice
		call(t, mux, "PUT", "/api/ai/models", choices, tc.status)
	}
	choices.Cheap = ModelChoice{"other-model", "high"}
	call(t, mux, "PUT", "/api/ai/models", choices, 200)
	// An app from before an update doesn't send them.
	call(t, mux, "PUT", "/api/ai/models", map[string]any{"model": choices.Model, "models": choices.Models, "imageModels": []string{}, "imageModel": ""}, 200)
	if s.Config().Cheap != choices.Cheap {
		t.Errorf("%+v", s.Config())
	}
	call(t, mux, "PUT", "/api/ai/models", map[string]any{"model": choices.Model, "models": choices.Models, "imageModels": []string{}, "imageModel": "", "cheap": ModelChoice{}}, 200)
	if s.Config().Cheap != (ModelChoice{}) {
		t.Errorf("%+v", s.Config())
	}
}

// What helpers brought cost much, so it goes last when a run needs room.
func TestReportsStayLongest(t *testing.T) {
	long := strings.Repeat("word ", 1000)
	w := &work{toolHistory: []message{
		{Role: "assistant", ToolCalls: make([]toolCall, 1)}, {Role: "tool", Content: long, dear: true},
		{Role: "assistant", ToolCalls: make([]toolCall, 1)}, {Role: "tool", Content: long},
		{Role: "assistant", ToolCalls: make([]toolCall, 1)}, {Role: "tool", Content: long},
	}}
	there := func() (list []bool) {
		for _, m := range w.toolHistory {
			if m.Role == "tool" {
				list = append(list, m.Content == long)
			}
		}
		return list
	}
	if w.clear(1e6, 1); !slices.Equal(there(), []bool{true, false, true}) {
		t.Errorf("first %v", there())
	}
	if w.clear(1e6, 1); !slices.Equal(there(), []bool{false, false, true}) {
		t.Errorf("then %v", there())
	}
	if w.clear(1e6, 1) {
		t.Error("cleared something without need")
	}
}

func TestTheWebIsReadSideBySide(t *testing.T) {
	var together sync.WaitGroup
	together.Add(2)
	search := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		together.Done()
		together.Wait()
		fmt.Fprintf(w, `{"results":[{"title":"About %s","url":"https://example.org/"}]}`, r.URL.Query().Get("q"))
	}))
	defer search.Close()
	s, _, _ := fixture(t, nil)
	s.web = tools.NewWebAccess(tools.WebConfig{SearchURL: search.URL})
	w := prepared(t, s, snapshot("pages", "one two"))
	var said []string
	w.send = func(e RunEvent) {
		if e.Progress != "" {
			said = append(said, e.Progress)
		}
	}
	calls := []toolCall{toolCallOf("1", "web_search", `{"query":"a"}`), toolCallOf("2", "list", `{}`), toolCallOf("3", "web_search", `{"query":"b"}`)}
	if _, err := w.addResults(t.Context(), completion{ToolCalls: calls}); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"About a", "Main.md", "About b"} {
		if m := w.toolHistory[i+1]; !strings.Contains(m.Content.(string), want) {
			t.Errorf("%d: %s", i, m.Content)
		}
	}
	if len(w.activity) != 3 || w.activity[2].Query != "b" {
		t.Errorf("%+v", w.activity)
	}
	// All three read-only calls run in one batch with one quiet progress line.
	if !slices.Equal(said, []string{"Reading 3 sources…"}) {
		t.Errorf("said %q", said)
	}
	// Identical tools in a batch share their single progress line.
	said = nil
	together.Add(2)
	calls = []toolCall{toolCallOf("1", "web_search", `{"query":"a"}`), toolCallOf("2", "web_search", `{"query":"b"}`)}
	if _, err := w.addResults(t.Context(), completion{ToolCalls: calls}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(said, []string{"Searching the web…"}) {
		t.Errorf("said %q", said)
	}
	said = nil
	together.Add(2)
	calls = []toolCall{toolCallOf("1", "web_search", `{"query":"a"}`), toolCallOf("2", "web_search", `{"query":"b"}`), toolCallOf("3", "open_url", `{"url":"http://127.0.0.1/"}`)}
	if _, err := w.addResults(t.Context(), completion{ToolCalls: calls}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(said, []string{"Reading 3 sources…"}) {
		t.Errorf("said %q", said)
	}
}

func TestTheCallsOfHelpersCount(t *testing.T) {
	var helpers, own atomic.Int32
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if isHelper(in) {
			// It would read without an end.
			sendTool(w, "1", "read", fmt.Sprintf(`{"id":"Alpha.md","from":%d}`, helpers.Add(1)))
			return
		}
		if own.Add(1) == 1 {
			sendTool(w, "h", "ask_helpers", `{"tasks":[{"title":"a","task":"read"}]}`)
			return
		}
		sendChunks(w, "Without a report.")
	})
	s.maxCalls = 10
	addNotes(t, store, map[string]string{"Alpha.md": strings.Repeat("Alpha is here. ", 20)})
	_, e := runEvents(t, mux, snapshot("count", "one two"))
	if e.Error != "" || e.Reply != "Without a report." {
		t.Errorf("%+v", e)
	}
	if n := helpers.Load(); n > 10 {
		t.Errorf("a helper made %d calls", n)
	}
	if n := own.Load(); n != 2 {
		t.Errorf("the run made %d calls", n)
	}
}

// Only the browser can show a canvas, and it answers the run.
func TestAHelperAsksForACanvas(t *testing.T) {
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch last := in.Messages[len(in.Messages)-1]; {
		case isHelper(in) && last.Role == "user":
			if in.offers("read_canvas") {
				t.Error("a helper can look at canvases")
			}
			sendTool(w, "1", "read_canvas", `{"id":"Plan.excalidraw"}`)
		case isHelper(in):
			sendChunks(w, "Report.")
		case last.Role == "user":
			sendTool(w, "h", "ask_helpers", `{"tasks":[{"title":"a","task":"Look at Plan.excalidraw"}]}`)
		case strings.Contains(last.Content, "Report"):
			sendTool(w, "2", "read", `{"id":"Extra.md"}`)
		default:
			sendChunks(w, "Done.")
		}
	})
	withRoles(s)
	addAsset(t, store, "plan", "Plan.excalidraw", []byte(`{"type":"excalidraw","elements":[]}`))
	if _, final := runEvents(t, mux, snapshot("canvas", "one two")); final.Reply != "Done." || panics.Swap(0) != 0 {
		t.Fatalf("%+v", final)
	}
}

// A mistake in a tool keeps nobody else from the vault.
func TestAToolThatPanicsLeavesTheDesk(t *testing.T) {
	w := &work{crew: crew{desk: new(sync.RWMutex)}}
	func() {
		defer func() { _ = recover() }()
		defer w.sitDown()()
		panic("a mistake")
	}()
	if !w.desk.TryLock() {
		t.Error("the others wait for good")
	}
	w.desk.Unlock()
	func() {
		defer func() { _ = recover() }()
		defer w.readDesk()()
		panic("a read mistake")
	}()
	if !w.desk.TryLock() {
		t.Error("a panicked reader held the desk")
	}
	w.desk.Unlock()
}

func TestHelperResolvesSiblingFilesBesideOpenPage(t *testing.T) {
	var helperRead string
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		if isHelper(in) {
			if last.Role == "user" {
				sendTool(w, "1", "read", `{"id":"Sibling.md"}`)
				return
			}
			helperRead = last.Content
			sendChunks(w, "Read sibling.")
			return
		}
		if last.Role == "user" {
			sendTool(w, "h", "ask_helpers", `{"tasks":[{"title":"check","task":"Read Sibling.md"}]}`)
			return
		}
		sendChunks(w, "Done.")
	})
	withRoles(s)
	addNotes(t, store, map[string]string{
		"Sub/Current.md": "Current note.",
		"Sub/Sibling.md": "Found beside current.",
	})
	doc, err := store.Read("Sub-Current-md")
	if err != nil {
		t.Fatal(err)
	}
	q := RunRequest{
		ID: "helper-sib", DocumentID: doc.ID, Text: doc.Text, Hash: hashOf(doc.Text), BaseRevision: doc.Revision,
		Prompt: "Ask helper",
	}
	_, e := runEvents(t, mux, q)
	if e.Error != "" || e.Reply != "Done." {
		t.Fatalf("%+v", e)
	}
	if !strings.Contains(helperRead, "Found beside current.") {
		t.Fatalf("helper failed to resolve sibling file beside open page: %s", helperRead)
	}
}
