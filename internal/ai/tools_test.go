package ai

import (
	"bytes"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"folio/internal/tools"
)

func TestModelCanCorrectItsMistakes(t *testing.T) {
	wrong := []struct{ tool, args, want string }{
		{"search_note", `{"id":"Main.md","query":"foo(?=bar)","regex":true}`, "RE2"},
		{"search_note", `{"id":"Main.md","query":"line","limit":90}`, "limit of 1 to 50"},
		{"read", `{"id":"Main.md","from":90000}`, "0 to 30000"},
		{"read", `{"id":"Missing.md"}`, "not_found"},
		{"read_asset", `{"id":"Missing.pdf"}`, "not_found"},
		{"read_asset", `{"id":"Backup.zip"}`, "format is not supported"},
		{"list_threads", `{"id":"Main.md","threadId":"missing"}`, "no such discussion"},
		{"list_tags", `[]`, "Invalid arguments"},
		{"patch_note", `{"id":"Main.md","edits":[{"expectedText":"line","replacement":"x"}]}`, "more than once"},
		{"patch_note", `{"id":"Main.md","edits":[{"expectedText":"line","replacement":"x"}],"finalReply":1}`, "Invalid arguments"},
		{"apply_edits", `{}`, "no such tool"},
		{"web_search", `{"query":"x"}`, "no such tool"},
	}
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Messages) == 2 {
			var calls []toolCall
			for i, c := range wrong {
				call := toolCall{Index: new(i), ID: fmt.Sprint(i), Type: "function"}
				call.Function.Name, call.Function.Arguments = c.tool, c.args
				calls = append(calls, call)
			}
			sendCalls(w, calls)
			return
		}
		sendChunks(w, "done")
	})
	addAsset(t, store, "zip", "Backup.zip", []byte("PK\x03\x04"))
	q := snapshot("mistakes", strings.Repeat("line\n", 6000))
	if _, e := runEvents(t, mux, q); e.Error != "" || e.Reply != "done" {
		t.Errorf("a mistake ended the run: %+v", e)
	}
	w := prepared(t, s, q)
	w.learn("comments")
	for _, c := range wrong {
		var result struct {
			Code, Message string
		}
		got := use(t, w, c.tool, c.args)
		if json.Unmarshal([]byte(got), &result, json.MatchCaseInsensitiveNames(true)) != nil || !strings.Contains(result.Code+": "+result.Message, c.want) {
			t.Errorf("%s %s: %s", c.tool, c.args, got)
		}
	}
	if edits, actions := w.proposal(); len(edits)+len(actions) > 0 {
		t.Error("a mistake left a change")
	}
}

func TestManyCallsInOneAnswer(t *testing.T) {
	notes, calls := map[string]string{}, []toolCall{}
	for i := range 12 {
		path := fmt.Sprintf("Trips/%d.md", i)
		notes[path] = fmt.Sprintf("Budget: %d euros", 100+i)
		call := toolCall{Index: new(i), ID: fmt.Sprint(i), Type: "function"}
		call.Function.Name, call.Function.Arguments = "read", `{"id":"`+path+`"}`
		calls = append(calls, call)
	}
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Messages) == 2 {
			sendCalls(w, calls)
			return
		}
		results := in.Messages[3:]
		if len(results) != len(calls) {
			t.Errorf("%d results for %d calls", len(results), len(calls))
			return
		}
		for i, m := range results {
			if m.ToolCallID != calls[i].ID || !strings.Contains(m.Content, fmt.Sprintf("Budget: %d euros", 100+i)) {
				t.Errorf("call %d: %+v", i, m)
			}
		}
		sendChunks(w, "The last one.")
	})
	addNotes(t, store, notes)
	if _, e := runEvents(t, mux, snapshot("trips", "one two")); e.Error != "" || e.Reply != "The last one." {
		t.Errorf("%+v", e)
	}
}

func TestToolCallWithoutArguments(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Messages) == 2 {
			sendTool(w, "tags", "list_tags")
			return
		}
		if in.Messages[2].ToolCalls[0].Function.Arguments != "{}" || !strings.Contains(in.Messages[3].Content, `"tags"`) {
			t.Errorf("unexpected tool round: %+v", in.Messages[2:])
		}
		sendChunks(w, "done")
	})
	if _, e := runEvents(t, mux, snapshot("empty", "one two")); e.Error != "" || e.Reply != "done" {
		t.Fatal(e)
	}
}

func TestTheLastChangeCanBringTheAnswer(t *testing.T) {
	const good = `{"id":"Main.md","edits":[{"expectedText":"one","replacement":"1"}],"finalReply":"Changed it."}`
	for name, tc := range map[string]struct {
		second string // of two calls in one answer
		rounds int
		reply  string
	}{
		"alone":                  {"", 1, "Changed it."},
		"with another":           {`{"path":"New.md","text":"new"}`, 1, "Changed it."},
		"with one that is wrong": {`{"path":"Extra.md","text":"new"}`, 2, "Sorry."},
	} {
		rounds := 0
		_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
			if rounds++; rounds > 1 {
				sendChunks(w, "Sorry.")
				return
			}
			edit := toolCall{Index: new(0), ID: "edit", Type: "function"}
			edit.Function.Name, edit.Function.Arguments = "patch_note", good
			calls := []toolCall{edit}
			if tc.second != "" {
				create := toolCall{Index: new(1), ID: "create", Type: "function"}
				create.Function.Name, create.Function.Arguments = "create_note", tc.second
				calls = append(calls, create)
			}
			sendCalls(w, calls)
		})
		_, done := runEvents(t, mux, snapshot("last", "one two"))
		if done.Error != "" || done.Reply != tc.reply || rounds != tc.rounds || len(done.Edits) != 1 {
			t.Errorf("%s: %d rounds, %+v", name, rounds, done)
		}
	}
}

func TestLongSummaryKeepsTheChanges(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		sendTool(w, "edit", "patch_note", `{"id":"Main.md","edits":[{"expectedText":"one","replacement":"1"}],"finalReply":"`+strings.Repeat("я", 5000)+`"}`)
	})
	_, done := runEvents(t, mux, snapshot("long", "one two"))
	if len(done.Edits) != 1 || len(done.Reply) > summaryBytes || !strings.HasSuffix(done.Reply, "я…") {
		t.Fatalf("%d bytes, %+v", len(done.Reply), done)
	}
}

func TestARunIsBounded(t *testing.T) {
	calls := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls++
		sendTool(w, "range", "read", `{"id":"Main.md"}`)
	})
	q := snapshot("calls", strings.Repeat("a", 50000))
	s.maxCalls = 2
	if _, e := runEvents(t, mux, q); e.Error != errCalls.Error() || calls != 2 {
		t.Errorf("did not stop at the provider budget: %d calls, %+v", calls, e)
	}
	// After a while there is nothing left to read, and the model goes on.
	calls = 0
	s.maxCalls, q.ID = 20, "history"
	if _, e := runEvents(t, mux, q); e.Error != errCalls.Error() || calls != 20 {
		t.Errorf("did not stop a model that only reads: %d calls, %+v", calls, e)
	}
	// Cheap searches that find nothing fit many times into one answer.
	w := prepared(t, s, q)
	for range maxLookups {
		if got := use(t, w, "search_note", `{"id":"Main.md","query":"b"}`); got != `{"matches":[]}` {
			t.Fatal(got)
		}
	}
	if got := use(t, w, "search_note", `{"id":"Main.md","query":"b"}`); !strings.Contains(got, `"code":"budget"`) {
		t.Errorf("allowed any number of lookups: %s", got)
	}
	w = prepared(t, s, q)
	long := completion{Content: strings.Repeat("a", writtenBytes), ToolCalls: []toolCall{{ID: "1"}}}
	if _, err := w.addResults(t.Context(), long); err != errCalls {
		t.Error("allowed the model to write any amount")
	}
}

func TestAnAnswerFromAPartOfTheNotes(t *testing.T) {
	notes, calls := map[string]string{}, []toolCall{}
	for i := range 12 {
		path := fmt.Sprintf("Trips/%02d.md", i)
		notes[path] = strings.Repeat("a", 7000) + fmt.Sprintf(" %d euros", 100+i)
		calls = append(calls, toolCall{Index: new(i), ID: fmt.Sprint(i), Type: "function"})
		calls[i].Function.Name, calls[i].Function.Arguments = "read", `{"id":"`+path+`"}`
	}
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch len(in.Messages) {
		case 2:
			sendCalls(w, calls)
		case 3 + 12:
			read, size := 0, 0
			for _, m := range in.Messages[3:] {
				if size += len(m.Content); strings.Contains(m.Content, " euros") {
					read++
				} else if !strings.Contains(m.Content, `"code":"budget"`) || !strings.Contains(m.Content, `"bytesLeft":`) {
					t.Errorf("unexpected result: %s", m.Content)
				}
			}
			if read != 9 || size > leastRead+3<<10 {
				t.Errorf("%d notes in %d bytes", read, size)
			}
			// Something short still fits.
			sendTool(w, "find", "search_note", `{"id":"Trips/11.md","query":"euros"}`)
		default:
			if last := in.Messages[len(in.Messages)-1].Content; !strings.Contains(last, "111 euros") {
				t.Errorf("did not find it: %s", last)
			}
			sendChunks(w, "The last one.")
		}
	})
	s.maxRead = leastRead
	addNotes(t, store, notes)
	if _, e := runEvents(t, mux, snapshot("long-trips", "one two")); e.Error != "" || e.Reply != "The last one." {
		t.Errorf("%+v", e)
	}
}

func TestHowMuchARunReads(t *testing.T) {
	s, _, _ := fixture(t, nil)
	s.windows = map[string]int{"small": 32_000, "usual": 128_000, "large": 1_000_000}
	for _, tc := range []struct {
		model              string
		limit, chat, bytes int
	}{
		{"large", 256 << 10, 5_000, 256 << 10},
		{"large", 1 << 20, 5_000, 780_000},
		{"usual", 256 << 10, 5_000, 256 << 10},
		{"usual", 256 << 10, 60_000, 144_000}, // beside a long chat
		{"small", 256 << 10, 5_000, 76_000},
		{"small", 256 << 10, 20_000, 64 << 10}, // the least
		{"large", 1000, 5_000, 1000},           // what the owner allows
	} {
		s.maxRead = tc.limit
		if got := s.mostRead(t.Context(), tc.model, tc.chat); got != tc.bytes {
			t.Errorf("%+v: %d", tc, got)
		}
	}
}

func TestTheLastStepAsksForAnAnswer(t *testing.T) {
	calls := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls++
		last := in.Messages[len(in.Messages)-1].Content
		if strings.Contains(last, "lastStep") != (calls == 4) {
			t.Errorf("call %d: %s", calls, last)
		}
		if calls == 4 {
			sendChunks(w, "This is what I found so far.")
			return
		}
		sendTool(w, fmt.Sprint(calls), "list_tags", `{}`)
	})
	s.maxCalls = 4
	if _, e := runEvents(t, mux, snapshot("last", "one two")); e.Error != "" || e.Reply != "This is what I found so far." {
		t.Errorf("%+v", e)
	}
}

func TestPicturesOfToolsDoNotEndARun(t *testing.T) {
	calls, seen := 0, 0
	_, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		data, _ := io.ReadAll(r.Body)
		if calls++; calls == 1 {
			sendTool(w, "look", "read_asset", `{"id":"manual.pdf"}`)
			return
		}
		if bytes.Contains(data, []byte("application/pdf")) {
			seen++
		} else if !bytes.Contains(data, []byte("as many pictures and files as one message allows")) {
			t.Errorf("call %d does not say why the file is gone", calls)
		}
		if calls == 12 {
			sendChunks(w, "Done.")
			return
		}
		sendTool(w, fmt.Sprint(calls), "list_tags", `{}`)
	})
	pdf := make([]byte, 6<<20)
	copy(pdf, "%PDF-1.7\n")
	addAsset(t, store, "pdf", "manual.pdf", pdf)
	if _, e := runEvents(t, mux, snapshot("pictures", "one two")); e.Error != "" || e.Reply != "Done." || seen != 8 {
		t.Errorf("saw it %d times: %+v", seen, e)
	}
}

func TestNothingLeftToRead(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addAsset(t, store, "gif", "chart.gif", []byte("GIF89a"))
	w := prepared(t, s, snapshot("full", "one two"))
	w.resultBytes = leastRead
	if got := use(t, w, "read_asset", `{"id":"chart.gif"}`); !strings.Contains(got, `"code":"budget"`) {
		t.Error(got)
	}
	for _, m := range w.toolHistory {
		if m.view != nil {
			t.Error("showed a picture whose result did not fit")
		}
	}
	// A change says what became of it.
	if got := use(t, w, "patch_note", `{"id":"Main.md","edits":[{"expectedText":"three","replacement":"3"}]}`); !strings.Contains(got, "code") || strings.Contains(got, "budget") {
		t.Error(got)
	}
	if got := use(t, w, "patch_note", `{"id":"Main.md","edits":[{"expectedText":"one","replacement":"1"}]}`); strings.Contains(got, "code") {
		t.Error(got)
	}
	if edits, _ := w.proposal(); len(edits) != 1 {
		t.Errorf("%+v", edits)
	}
}

// Prompts are private, so a run has no more ways out than it needs.
func TestResearchOnTheWeb(t *testing.T) {
	search := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("q") != "example news" {
			t.Error(r.URL)
		}
		fmt.Fprint(w, `{"results":[{"title":"Story","url":"https://source.example/story","content":"news"}]}`)
	}))
	defer search.Close()
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch len(in.Messages) {
		case 2:
			sendTool(w, "find", "web_search", `{"query":"example news"}`)
		case 4:
			if !strings.Contains(in.Messages[3].Content, "https://source.example/story") {
				t.Error("search result missing")
			}
			sendTool(w, "open", "open_url", `{"url":"http://127.0.0.1/"}`)
		default:
			if !strings.Contains(in.Messages[5].Content, `"code"`) {
				t.Error("opened a page of this machine")
			}
			sendChunks(w, "[Story](https://source.example/story)")
		}
	})
	s.web = tools.NewWebAccess(search.URL, "")
	if _, done := runEvents(t, mux, snapshot("research", "one two")); done.Error != "" || done.Reply != "[Story](https://source.example/story)" {
		t.Fatal(done)
	}
}
