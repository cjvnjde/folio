package ai

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestALongRunMakesRoom(t *testing.T) {
	const notes = 40
	long := map[string]string{}
	for i := range notes {
		long[fmt.Sprintf("Sources/%02d.md", i)] = fmt.Sprintf("result %d.\n", i) + strings.Repeat("Many words.\n", 1000)
	}
	calls, largest, changes, lastFirst := 0, 0, 0, ""
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		size := 0
		for _, m := range in.Messages {
			size += len(m.Content)
		}
		largest = max(largest, size)
		if calls > 0 {
			if last := in.Messages[len(in.Messages)-1]; !strings.Contains(last.Content, fmt.Sprintf("result %d.", calls-1)) {
				t.Errorf("call %d lost the latest result", calls)
			}
			// The cache of the provider ends where something changed, so that must be rare.
			if first := in.Messages[3].Content; first != lastFirst {
				lastFirst = first
				changes++
			}
		}
		if calls == notes {
			if !strings.Contains(in.Messages[3].Content, clearedNote) {
				t.Error("the first result is still there")
			}
			sendChunks(w, "All read.")
			return
		}
		sendTool(w, fmt.Sprint(calls), "read", fmt.Sprintf(`{"id":"Sources/%02d.md"}`, calls))
		calls++
	})
	s.maxCalls = 1000
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 64_000}})
	addNotes(t, store, long)
	if _, e := runEvents(t, mux, snapshot("long", "one two")); e.Error != "" || e.Reply != "All read." {
		t.Fatalf("%+v", e)
	}
	if limit := room(64_000) * tokenBytes; largest > limit+20_000 {
		t.Errorf("sent %d bytes, of %d", largest, limit)
	}
	if changes != 2 {
		t.Errorf("the first result changed %d times", changes)
	}
}

func TestARunThatGoesInCircles(t *testing.T) {
	calls := 0
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls++
		last := in.Messages[len(in.Messages)-1].Content
		if told := strings.Contains(last, `"repeated"`); told != (calls > sameCalls) {
			t.Errorf("call %d: %s", calls, last)
		}
		if strings.Contains(last, "lastStep") {
			sendChunks(w, "I can't find it.")
			return
		}
		sendTool(w, fmt.Sprint(calls), "search", `{"query":"nowhere"}`)
	})
	if _, e := runEvents(t, mux, snapshot("circles", "one two")); e.Error != "" || e.Reply != "I can't find it." || calls != circleCalls+1 {
		t.Errorf("%d calls: %+v", calls, e)
	}

	var c circle
	for i := range failedCalls {
		if _, ok := c.goesOn(toolCallOf("1", "read", fmt.Sprint(i)), result{Failed: true}); ok != (i < failedCalls-1) {
			t.Errorf("%d failures: %v", i+1, ok)
		}
	}
	if _, ok := c.goesOn(toolCallOf("1", "read", "x"), result{}); !ok {
		t.Error("one that worked is a new start")
	}
	for range circleCalls + 1 {
		if r, ok := c.goesOn(toolCallOf("1", askOwner.Name, `{"text":"And now?"}`), result{Content: "Yes"}); !ok || r.Content != "Yes" {
			t.Fatalf("an answer of the owner got lost: %+v", r)
		}
	}
	for i := range circleCalls {
		if _, ok := c.goesOn(toolCallOf("1", askOwner.Name, `{}`), result{Failed: true}); ok != (i < circleCalls-1) {
			t.Errorf("question %d that can't be asked: %v", i+1, ok)
		}
	}
}

// A cleared result tells the model to make the call again if it needs it.
func TestAClearedResultCanBeReadAgain(t *testing.T) {
	w := &work{}
	page := `{"text":"` + strings.Repeat("a", 2*keptResult) + `"}`
	for i := range circleCalls + 1 {
		call := toolCallOf(fmt.Sprint(i), "read", `{"id":"Book.md"}`)
		r, ok := w.goesOn(call, result{Content: page})
		if !ok || r.Content != page {
			t.Fatalf("read %d: %v %.80s", i+1, ok, r.Content)
		}
		w.toolHistory = append(w.toolHistory, message{Role: "assistant", ToolCalls: []toolCall{call}}, message{Role: "tool", ToolCallID: call.ID, Content: r.Content})
		if !w.clear(1e6, 0) {
			t.Fatal("nothing was cleared")
		}
	}
}

// A provider reuses its work only when a request starts exactly like one before.
func TestTheNextMessageStartsLikeTheLast(t *testing.T) {
	type sentRequest struct {
		Messages []jsontext.Value `json:"messages"`
		Tools    jsontext.Value   `json:"tools"`
	}
	var requests []sentRequest
	step := 0
	s, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var in sentRequest
		if err := json.UnmarshalRead(r.Body, &in); err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(in.Messages) > 0 && strings.Contains(string(in.Messages[0]), "Name a chat by its topic.") {
			sendChunks(w, "Title")
			return
		}
		requests = append(requests, in)
		switch step++; step {
		case 1:
			fmt.Fprint(w, `data: {"choices":[{"delta":{"reasoning":"First look."}}]}`+"\n\n")
			sendTool(w, "1", "read", `{"id":"Extra.md"}`)
		case 2:
			sendTool(w, "2", "search", `{"query":"`+strings.Repeat("reference ", 20)+`"}`)
		default:
			sendChunks(w, fmt.Sprint("answer ", step))
		}
	})
	addNotes(t, store, map[string]string{"Long.md": "text"})
	q := snapshot("first", "one two")
	q.ConversationID = "chat"
	runEvents(t, mux, q)
	same := func(name string, from, to int, want bool) {
		t.Helper()
		a, b := requests[from], requests[to]
		got := len(b.Messages) > len(a.Messages) && bytes.Equal(a.Tools, b.Tools) &&
			slices.EqualFunc(a.Messages, b.Messages[:len(a.Messages)], func(x, y jsontext.Value) bool { return bytes.Equal(x, y) })
		if got != want {
			t.Errorf("%s: starts the same is %v\n%s\n%s", name, got, a.Messages, b.Messages)
		}
	}
	same("inside a run", 0, 2, true)

	q.ID, q.Prompt = "second", "And then?"
	runEvents(t, mux, q)
	same("the next message", 2, 3, true)
	if text := string(requests[3].Messages[len(requests[2].Messages)]); !strings.Contains(text, "answer 3") {
		t.Errorf("the answer is missing: %s", text)
	}

	// Another model has nothing of it, so the chat gets shorter for good.
	q.ID, q.Model = "third", "other-model"
	runEvents(t, mux, q)
	same("another model", 3, 4, false)
	var left int
	if err := s.db.QueryRow(`SELECT count(*) FROM ai_turns WHERE sent<>'' AND request_id<>'third'`).Scan(&left); err != nil || left != 0 {
		t.Error(left, err)
	}
	q.ID = "fourth"
	runEvents(t, mux, q)
	same("the same model again", 4, 5, true)

	// And so does a chat that rested.
	if _, err := s.db.Exec(`UPDATE ai_turns SET finished=?`, time.Now().Add(-2*warmTime).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	q.ID = "fifth"
	runEvents(t, mux, q)
	if text := string(requests[6].Messages[1]); !strings.Contains(text, `instruction`) || strings.Contains(text, "editable") {
		t.Errorf("an old message has its page: %s", text)
	}
}

// A chat that is just short enough would leave no room for what a long run reads.
func TestALongRunAfterALongChat(t *testing.T) {
	const reads = 30
	calls, changes, summaries := 0, 0, 0
	notes := map[string]string{}
	for i := range reads {
		notes[fmt.Sprintf("Sources/%02d.md", i)] = fmt.Sprintf("result %d.\n", i) + strings.Repeat("Many words.\n", 500)
	}
	var before []string
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.sums() {
			summaries++
			sendChunks(w, "summary")
			return
		}
		if in.Instruction != "Research" {
			sendChunks(w, "answer "+strings.Repeat(" word", 12_500))
			return
		}
		results := in.results()
		if !slices.Equal(before, results[:min(len(before), len(results))]) {
			changes++
		}
		if before = results; calls == reads {
			sendChunks(w, "All read.")
			return
		}
		sendTool(w, fmt.Sprint(calls), "read", fmt.Sprintf(`{"id":"Sources/%02d.md"}`, calls))
		calls++
	})
	s.maxCalls = 1000
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 128_000}})
	addNotes(t, store, notes)
	q := longChat(t, mux, 5)
	q.ID, q.Prompt = "research", "Research"
	if _, final := runEvents(t, mux, q); final.Reply != "All read." || summaries == 0 || changes > 0 {
		t.Fatalf("%d summaries, %d times cleared: %+v", summaries, changes, final)
	}
}

func TestCirclesAfterARestart(t *testing.T) {
	calls := 0
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if calls++; calls == circleCalls {
			close(waiting)
			<-r.Context().Done()
			return
		}
		if strings.Contains(in.Messages[len(in.Messages)-1].Content, "lastStep") {
			sendChunks(w, "I can't find it.")
			return
		}
		sendTool(w, fmt.Sprint(calls), "search", `{"query":"nowhere"}`)
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("circles", "one two"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	// The sixth call was asked for twice, and then comes the answer.
	if final := followed(t, fresh, "circles"); final.Error != "" || calls != circleCalls+2 {
		t.Fatalf("%d requests: %+v", calls, final)
	}
}

// On a 1M-window model, a single-turn burst above softRoom (256k) should spill into
// hardRoom without clearing one small tool result per step (which would thrash the
// cache), then clear in a batch once enough clearable results build up, and fall back
// to keeping one step if the last two steps alone exceed hardRoom.
func TestLargeWindowSpillsWithoutThrashingCache(t *testing.T) {
	s, _, _ := fixture(t, nil)
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 1_000_000}})

	step := func(id string, tokens int) []message {
		return []message{
			{Role: "assistant", ToolCalls: []toolCall{toolCallOf(id, "read", `{}`)}},
			{Role: "tool", ToolCallID: id, Content: strings.Repeat("x", tokens*tokenBytes)},
		}
	}
	base := message{Role: "user", Content: strings.Repeat("b", 300_000*tokenBytes)}

	// 1. Base (300k) > softRoom (256k) plus a small old tool result (4k) and two recent steps:
	// clearing 4k would still leave 300k (> softRoom), so makeRoom must not thrash the cache.
	w := &work{RunRequest: RunRequest{Model: "synthetic-model"}}
	w.toolHistory = append(w.toolHistory, step("1", 4_000)...)
	w.toolHistory = append(w.toolHistory, step("2", 2_000)...)
	w.toolHistory = append(w.toolHistory, step("3", 2_000)...)
	q := completionRequest{Model: w.Model, Messages: append([]message{base}, w.toolHistory...)}
	if s.makeRoom(t.Context(), w, q) {
		t.Fatal("cleared a tiny tool result while base alone exceeded softRoom")
	}

	// 2. Once old tool outputs reach a full batch (>= softRoom/2 = 128k), clear them together.
	w.toolHistory = slices.Concat(step("1", 130_000), step("2", 2_000), step("3", 2_000))
	q.Messages = append([]message{base}, w.toolHistory...)
	if !s.makeRoom(t.Context(), w, q) {
		t.Fatal("expected batch clear once clearable outputs reached softRoom/2")
	}
	if !strings.Contains(w.toolHistory[1].Content.(string), clearedNote) {
		t.Fatal("oldest large tool output was not cleared")
	}
	if strings.Contains(w.toolHistory[3].Content.(string), clearedNote) {
		t.Fatal("recent step was cleared unnecessarily")
	}

	// 3. When the two latest steps alone exceed hardRoom (872k), fall back to keeping 1 step.
	w.toolHistory = slices.Concat(step("1", 500_000), step("2", 450_000))
	q.Messages = append([]message{{Role: "user", Content: "go"}}, w.toolHistory...)
	if !s.makeRoom(t.Context(), w, q) {
		t.Fatal("expected hardRoom fallback to clear older of the two latest steps")
	}
	if !strings.Contains(w.toolHistory[1].Content.(string), clearedNote) {
		t.Fatal("first of two huge steps was not cleared at hardRoom")
	}
	if strings.Contains(w.toolHistory[3].Content.(string), clearedNote) {
		t.Fatal("the latest step itself must stay intact")
	}
}
