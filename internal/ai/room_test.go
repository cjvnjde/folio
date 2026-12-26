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
		requests = append(requests, in)
		w.Header().Set("Content-Type", "text/event-stream")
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
	// The last message had nothing but the page, which is not worth keeping.
	requests[4].Messages = requests[4].Messages[:len(requests[4].Messages)-1]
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
