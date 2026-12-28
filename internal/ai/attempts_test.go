package ai

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

// tries is a provider for a chat where the second message gets no answer: it reads a note,
// starts to write, and then waits or breaks off. The rest of the messages get "ok".
type tries struct {
	end  func(w http.ResponseWriter, r *http.Request)
	seen []providerInput
}

func (p *tries) answer(w http.ResponseWriter, r *http.Request, in providerInput) {
	p.seen = append(p.seen, in)
	switch len(p.seen) {
	case 2:
		sendTool(w, "look", "read", `{"id":"Extra.md"}`)
	case 3:
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"So far I found\"}}]}\n\n")
		w.(http.Flusher).Flush()
		p.end(w, r)
	default:
		sendChunks(w, "ok")
	}
}

func (p *tries) last() string { return p.seen[len(p.seen)-1].said() }

func triedTwice(t *testing.T) (*tries, *Service, *vault.Store, http.Handler) {
	t.Helper()
	p := &tries{end: func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }}
	s, store, mux := fixture(t, p.answer)
	if _, e := runEvents(t, mux, inOwnChat("first", "chat", "Hello")); e.Reply != "ok" {
		t.Fatalf("%+v", e)
	}
	return p, s, store, mux
}

// stopAt sends a message and stops the answer once the owner has read this much of it.
func stopAt(t *testing.T, s *Service, mux http.Handler, q RunRequest, text string) {
	t.Helper()
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	eventually(t, "the answer did not begin", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return strings.Contains(fmt.Sprintf("%s", s.runs[q.ID].frames), text)
	})
	call(t, mux, "DELETE", "/api/ai/runs/"+q.ID, nil, 204)
	if e := followed(t, mux, q.ID); e.Error == "" {
		t.Fatalf("%+v", e)
	}
}

func (s *Service) attempts(t *testing.T) (rows int) {
	t.Helper()
	if err := s.db.QueryRow(`SELECT count(*) FROM ai_attempts`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestTheNextMessageKnowsTheStoppedAnswer(t *testing.T) {
	p, s, store, mux := triedTwice(t)
	stopAt(t, s, mux, inOwnChat("second", "chat", "Look into it"), "So far I ")
	if got := ownChatOf(t, mux, "chat").Messages; len(got) != 2 {
		t.Fatalf("the owner took the message back: %+v", got)
	}
	_, e := runEvents(t, mux, inOwnChat("third", "chat", "Only the dates"))
	if e.Reply != "ok" || len(e.Activity) != 1 || e.Activity[0].Text != "Took up the answer that was stopped" {
		t.Fatalf("%+v", e)
	}
	said := p.last()
	for _, want := range []string{"Look into it", "read{\"id\":\"Extra.md\"}", "So far I found\n\n(The owner stopped this answer here."} {
		if strings.Count(said, want) != 1 {
			t.Errorf("%q is not there once: %s", want, said)
		}
	}
	// The provider has all of it until the last words in its cache.
	before, now := p.seen[2].Messages, p.seen[3].Messages
	for i, m := range before {
		if fmt.Sprint(m) != fmt.Sprint(now[i]) {
			t.Errorf("message %d is not as it was: %+v %+v", i, m, now[i])
		}
	}
	if s.attempts(t) != 0 {
		t.Error("the answer has it now")
	}
	// It stays in the chat, also when the provider has forgotten it.
	s, mux = restarted(t, s, store)
	s.warm = 0
	if _, e = runEvents(t, mux, inOwnChat("fourth", "chat", "And now?")); len(e.Activity) != 0 {
		t.Errorf("%+v", e.Activity)
	}
	if said = p.last(); strings.Count(said, "Look into it") != 1 || strings.Count(said, "The owner stopped this answer here.") != 1 || !strings.HasSuffix(said, "assistant ok") {
		t.Error(said)
	}
}

func TestTheNextMessageKnowsTheAnswerThatFailed(t *testing.T) {
	p, s, store, mux := triedTwice(t)
	p.end = func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "data: {\"error\":{\"code\":402,\"message\":\"synthetic\"}}\n\n")
	}
	if _, e := runEvents(t, mux, inOwnChat("second", "chat", "Look into it")); !strings.Contains(e.Error, "HTTP 402") {
		t.Fatalf("%+v", e)
	}
	// Also after a restart, and when the provider doesn't have it any more.
	s, mux = restarted(t, s, store)
	s.warm = 0
	_, e := runEvents(t, mux, inOwnChat("third", "chat", "Only the dates"))
	if len(e.Activity) != 1 || e.Activity[0].Text != "Took up the answer that failed" {
		t.Errorf("%+v", e)
	}
	if said := p.last(); strings.Count(said, "Look into it") != 1 || !strings.Contains(said, "This answer ended here with an error: ") || !strings.Contains(said, "HTTP 402") {
		t.Error(said)
	}
	if s.attempts(t) != 0 {
		t.Error("the answer has it now")
	}
}

// Its own steps are saved, so it must not get them twice.
func TestContinueDoesNotTakeUpItself(t *testing.T) {
	p, s, _, mux := triedTwice(t)
	p.end = func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "data: {\"error\":{\"code\":402,\"message\":\"synthetic\"}}\n\n")
	}
	runEvents(t, mux, inOwnChat("second", "chat", "Look into it"))
	call(t, mux, "POST", "/api/ai/runs/second/continue", nil, 200)
	e := followed(t, mux, "second")
	if e.Reply != "ok" || len(e.Activity) != 1 || e.Activity[0].Path != "Extra.md" {
		t.Errorf("%+v", e)
	}
	if all := fmt.Sprint(p.seen[len(p.seen)-1].Messages); strings.Contains(all, "ended here with an error") || strings.Count(all, "Look into it") != 1 {
		t.Error(all)
	}
	if s.attempts(t) != 0 {
		t.Error("the answer has it now")
	}
}

func TestSeveralStoppedAnswers(t *testing.T) {
	calls := 0
	var last providerInput
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last = in
		if calls++; calls > 2 {
			sendChunks(w, "ok")
			return
		}
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Try %d\"}}]}\n\n", calls)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	for _, id := range []string{"one", "two"} {
		stopAt(t, s, mux, inOwnChat(id, "chat", "Message "+id), "Try ")
	}
	// Another chat has nothing to do with it.
	runEvents(t, mux, inOwnChat("other", "elsewhere", "Hi"))
	if all := fmt.Sprint(last.Messages); strings.Contains(all, "Try") {
		t.Error(all)
	}
	runEvents(t, mux, inOwnChat("three", "chat", "Message three"))
	said := last.said()
	at := -1
	for _, want := range []string{"Message one", "Try 1", "Message two", "Try 2"} {
		next := strings.Index(said, want)
		if next <= at || strings.Count(said, want) != 1 {
			t.Errorf("%q is not in its place: %s", want, said)
		}
		at = next
	}
	if s.attempts(t) != 0 {
		t.Error("the answer has them now")
	}
}

func TestStoppedAnswersGoAway(t *testing.T) {
	_, s, _, mux := triedTwice(t)
	stopAt(t, s, mux, inOwnChat("second", "chat", "Look into it"), "So far I ")
	if s.attempts(t) != 1 {
		t.Fatal("nothing to delete")
	}
	call(t, mux, "DELETE", "/api/ai/chats/chat", nil, 204)
	if s.attempts(t) != 0 {
		t.Error("the chat is deleted, but not what was stopped in it")
	}
	keep := func(id, note string, finished time.Time) {
		t.Helper()
		if _, err := s.db.Exec(`INSERT INTO ai_attempts(request_id,document_id,conversation_id,parent,stopped,transcript,topics,sent,finished) VALUES (?,?,'c','',1,'[]','[]','{}',?)`, id, note, finished.UnixMilli()); err != nil {
			t.Fatal(err)
		}
	}
	keep("old", "", time.Now().Add(-keptFailures-time.Hour))
	keep("new", "", time.Now())
	if err := s.forgetOld(); err != nil || s.attempts(t) != 1 {
		t.Errorf("%d left: %v", s.attempts(t), err)
	}
	keep("note", "gone", time.Now())
	if _, err := s.db.Exec(`INSERT INTO vault_purged VALUES ('gone',1)`); err != nil || s.attempts(t) != 1 {
		t.Errorf("%d left: %v", s.attempts(t), err)
	}
}

// A provider refuses calls without a result.
func TestStoppedInTheMiddleOfCalls(t *testing.T) {
	calls := []toolCall{{ID: "a"}, {ID: "b"}}
	got := withResults([]message{{Role: "user"}, {Role: "assistant", ToolCalls: calls}, {Role: "tool", ToolCallID: "a", Content: "x"}})
	if len(got) != 4 || got[3].ToolCallID != "b" || !strings.Contains(got[3].Content.(string), "unfinished") {
		t.Errorf("%+v", got)
	}
	if got = withResults(got); len(got) != 4 {
		t.Errorf("%+v", got)
	}
	if got = withResults([]message{{Role: "user"}}); len(got) != 1 {
		t.Errorf("%+v", got)
	}
}
