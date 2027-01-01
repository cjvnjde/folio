package ai

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestScopedChatReplay(t *testing.T) {
	var calls atomic.Int32
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls.Add(1)
		if in.Model != "synthetic-model" || in.ReasoningEffort != nil {
			t.Error("missing model or overridden provider thinking default")
		}
		switch in.Instruction {
		case "Explain":
			if in.Editable == nil || plainPart(t, in.Editable) != "latest unsynced" || len(in.ReadOnly) != 1 || in.ReadOnly[0].Text != "explicit reference" || in.said() != "" {
				t.Errorf("wrong context: %+v", in)
			}
		case "Continue":
			if said := in.said(); !strings.Contains(said, `"instruction":"Explain"`) || !strings.HasSuffix(said, "assistant two chunks") {
				t.Errorf("lost conversation: %s", said)
			}
		case "New":
			if in.said() != "" {
				t.Error("new conversation received other history")
			}
		}
		sendChunks(w, "two ", "chunks")
	})
	q := snapshot("first", "latest unsynced")
	q.ContextIDs = []string{"extra"}
	for range 2 {
		stream, e := runEvents(t, mux, q)
		if stream != "two chunks" || e.Reply != stream || e.Error != "" || len(e.Edits) > 0 {
			t.Fatalf("bad answer: %s %+v", stream, e)
		}
	}
	if calls.Load() != 1 {
		t.Fatal("retry contacted provider twice")
	}
	q.Prompt = "Different"
	call(t, mux, "POST", "/api/ai/runs", q, 409)
	q.ID, q.Prompt, q.ConversationID = "second", "Continue", "first"
	runEvents(t, mux, q)
	q.ID, q.Prompt, q.ConversationID = "third", "New", "third"
	runEvents(t, mux, q)
	var chats []Conversation
	data := call(t, mux, "GET", "/api/files/main/chat", nil, 200)
	if json.Unmarshal(data, &chats) != nil || len(chats) != 2 || chats[0].ID != "third" || len(chats[1].Messages) != 4 || chats[1].Messages[1].Text != "two chunks" {
		t.Fatalf("invalid history: %s", data)
	}
	// A fresh service has no cached runs, but still rejects completed IDs.
	restarted, err := New(settingsFor(s.Config().Endpoint), store)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	fresh := http.NewServeMux()
	restarted.Register(fresh)
	call(t, fresh, "POST", "/api/ai/runs", q, 409)
}

func TestSavingAnAnswerBlocksNothingElse(t *testing.T) {
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		sendChunks(w, "answer")
	})
	writer, err := store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Rollback()
	if _, err := writer.Exec(`INSERT INTO ai_completed(request_id) VALUES ('other')`); err != nil {
		t.Fatal(err)
	}
	call(t, mux, "POST", "/api/ai/runs", snapshot("waiting", "one two"), 200)
	for range 20 {
		read := make(chan struct{})
		go func() {
			s.Config()
			close(read)
		}()
		select {
		case <-read:
		case <-time.After(2 * time.Second):
			t.Fatal("the session waits for the database")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := writer.Rollback(); err != nil {
		t.Fatal(err)
	}
	if _, e := runEvents(t, mux, snapshot("waiting", "one two")); e.Reply != "answer" || e.Error != "" {
		t.Fatal(e)
	}
}

func TestAbsentValuesAreLeftOut(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		for _, name := range []string{`"lines"`, `"bytes"`, `"selection"`} {
			if strings.Contains(in.Messages[1].Content, name) {
				t.Errorf("sent %s for a short page", name)
			}
		}
		sendChunks(w, "Hello")
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("short", "one two"), 200)
	const want = "id: \ndata: {\"delta\":\"Hello\"}\n\nid: \ndata: {\"done\":true,\"reply\":\"Hello\",\"cost\":[{\"role\":\"default\",\"model\":\"synthetic-model\",\"calls\":1,\"read\":0,\"cached\":0,\"written\":1}],\"soFar\":{\"cost\":0,\"exact\":true,\"atLeast\":true},\"contextUsed\":0,\"contextLimit\":96000}\n\n"
	got := string(call(t, mux, "GET", "/api/ai/runs/short/events", nil, 200))
	got = regexp.MustCompile(`(?m)^id: \w+-\d$`).ReplaceAllString(got, "id: ")
	got = regexp.MustCompile(`"(read|contextUsed)":\d+`).ReplaceAllString(got, `"$1":0`)
	if got != want {
		t.Error(got)
	}
}

func TestSlowRequestTimesOut(t *testing.T) {
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		<-r.Context().Done()
	})
	s.requestTimeout = 50 * time.Millisecond
	for path, body := range map[string]any{
		"/api/ai/images": ImageRequest{Prompt: "paint"},
		"/api/ai/emoji":  EmojiRequest{Query: "garden"},
	} {
		if got := string(call(t, mux, "POST", path, body, 502)); !strings.Contains(got, errTimeout.Error()) {
			t.Errorf("%s: %s", path, got)
		}
	}
}

func TestCancelDisconnectsProvider(t *testing.T) {
	entered, aborted := make(chan struct{}), make(chan struct{})
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		close(entered)
		select {
		case <-r.Context().Done():
			close(aborted)
		case <-time.After(3 * time.Second):
			t.Error("provider not canceled")
		}
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("stop", "one two"), 200)
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("provider not contacted")
	}
	call(t, mux, "DELETE", "/api/ai/runs/stop", nil, 204)
	select {
	case <-aborted:
	case <-time.After(2 * time.Second):
		t.Fatal("DELETE did not cancel upstream request")
	}
	if !bytes.Contains(call(t, mux, "GET", "/api/ai/runs/stop/events", nil, 200), []byte("canceled")) {
		t.Error("missing cancellation event")
	}
	if string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)) != "[]" {
		t.Fatal("canceled request stored")
	}
}

func TestEventsResumeAfterTheLastOne(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		sendChunks(w, "one", "two", "three")
	})
	runEvents(t, mux, snapshot("resumed", "one two"))
	name := s.runs["resumed"].name + "-"
	events := func(last string) (int, string) {
		r := httptest.NewRequest("GET", "/api/ai/runs/resumed/events", nil)
		r.Header.Set("Last-Event-ID", last)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	_, all := events("")
	if status, body := events(name + "0"); status != 200 || body != all {
		t.Errorf("from the start: %d %s", status, body)
	}
	if status, body := events(name + "2"); status != 200 || !strings.HasPrefix(body, "id: "+name+"3\ndata: {\"delta\":\"three\"}\n") || !strings.HasSuffix(all, body) {
		t.Errorf("after two: %d %s", status, body)
	}
	if status, body := events(name + "4"); status != 200 || body != "" {
		t.Errorf("after the last one: %d %s", status, body)
	}
	// The server started again since, so all of it comes again.
	if status, body := events("before-3"); status != 200 || !strings.HasSuffix(body, all) || !strings.Contains(body, `{"restarted":true}`) {
		t.Errorf("after another attempt: %d %s", status, body)
	}
	for _, last := range []string{name + "5", name + "-1", "x"} {
		if status, _ := events(last); status != 400 {
			t.Errorf("after %s: %d", last, status)
		}
	}
}

func TestOldestFinishedRunIsForgottenFirst(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Instruction == "Wait" {
			<-r.Context().Done()
			return
		}
		sendChunks(w, "done")
	})
	waiting := snapshot("waiting", "one two")
	waiting.Prompt = "Wait"
	call(t, mux, "POST", "/api/ai/runs", waiting, 200)
	for i := range maxRuns {
		runEvents(t, mux, snapshot(fmt.Sprint("run-", i), "one two"))
	}
	call(t, mux, "GET", "/api/ai/runs/run-0/events", nil, 404)
	call(t, mux, "GET", "/api/ai/runs/run-1/events", nil, 200)
	// It is still known as done, so that a late repeat costs nothing.
	call(t, mux, "POST", "/api/ai/runs", snapshot("run-0", "one two"), 409)
	call(t, mux, "DELETE", "/api/ai/runs/waiting", nil, 204)
}

// faulty is a provider with a mistake in its code.
type faulty struct{ provider }

func (f faulty) complete(ctx context.Context, req completionRequest, onText func(string)) (completion, error) {
	if len(req.Messages) > 0 && req.Messages[0].Content == titlePolicy {
		return f.provider.complete(ctx, req, onText)
	}
	panic("a mistake in Folio")
}

// A mistake in Folio ends the run that met it, and nothing else.
func TestARunSurvivesAPanic(t *testing.T) {
	s, _, mux := fixture(t, answers("Fine."))
	working := s.provider
	s.provider = faulty{working}
	if _, final := runEvents(t, mux, snapshot("broken", "one two")); final.Error != errFault.Error() || panics.Swap(0) != 1 {
		t.Fatalf("%+v", final)
	}
	s.provider = working
	if _, final := runEvents(t, mux, snapshot("works", "one two")); final.Error != "" || final.Reply != "Fine." {
		t.Fatalf("%+v", final)
	}
}

func TestOneStreamHasTheEventsOfSeveralRuns(t *testing.T) {
	s, _, mux, let, _ := queue(t)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	call(t, mux, "POST", "/api/ai/runs", snapshot("other", "one two"), 200)
	got := make(chan string)
	go func() {
		got <- string(call(t, mux, "GET", "/api/ai/events?run=first&watch=other&run=nowhere", nil, 200))
	}()
	followers := func(id string) int {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.runs[id].followers
	}
	eventually(t, "nobody follows it", func() bool { return followers("first") == 1 })
	if followers("other") != 0 {
		t.Error("who only watches can't take the changes")
	}
	let <- "An answer"
	let <- "An answer"
	all := <-got
	if !strings.HasPrefix(all, "event: nowhere\ndata: {\"gone\":true}\n\n") {
		t.Error(all)
	}
	for _, id := range []string{"first", "other"} {
		if !strings.Contains(all, "event: "+id+"\nid: "+s.runs[id].name+"-1\ndata: ") || strings.Count(all, `"done":true`) != 2 {
			t.Errorf("%s: %s", id, all)
		}
	}
	if followers("first") != 0 {
		t.Error("it is still followed")
	}
	last := s.runs["first"].name + "-" + strconv.Itoa(len(s.runs["first"].frames)-1)
	rest := string(call(t, mux, "GET", "/api/ai/events?run=first,"+last, nil, 200))
	if strings.Count(rest, "event: ") != 1 || !strings.Contains(rest, `"done":true`) {
		t.Error(rest)
	}
	for _, query := range []string{"", "?run=", "?run=first,x", "?run=a%20b" + strings.Repeat("&run=first", 2*maxRuns)} {
		call(t, mux, "GET", "/api/ai/events"+query, nil, 400)
	}
}
