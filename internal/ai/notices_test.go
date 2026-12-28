package ai

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

// noticed collects the notices of a service. Nobody has to wait for a page.
func noticed(s *Service) chan Notice {
	sent := make(chan Notice, 10)
	s.seenTimeout = time.Millisecond
	s.OnNotice(func(_ context.Context, n Notice) { sent <- n })
	return sent
}

func heard(t *testing.T, sent chan Notice) Notice {
	t.Helper()
	select {
	case n := <-sent:
		return n
	case <-time.After(5 * time.Second):
		t.Fatal("no notice")
		return Notice{}
	}
}

func none(t *testing.T, s *Service, sent chan Notice) {
	t.Helper()
	s.Close() // waits for all that goes on
	select {
	case n := <-sent:
		t.Errorf("%+v", n)
	default:
	}
}

// long lets the owner leave before the answer comes. A run that is over at once could
// still get a page that shows it.
func long(t *testing.T, s *Service, id string) {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.runs[id].started = s.runs[id].started.Add(-10 * time.Second)
}

func TestTheOwnerHearsOfAnAnswerWhenTheAppIsClosed(t *testing.T) {
	s, _, mux, let, _ := queue(t)
	sent := noticed(s)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
	long(t, s, "first")
	let <- "First answer"
	eventually(t, "the next one did not start", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.runs["second"] != nil
	})
	long(t, s, "second")
	let <- "## Result\n\nIt [works](https://example.org \"a source\"). " + strings.Repeat("More words. ", 50)
	n := heard(t, sent)
	if n.Title != "Main" || n.Path != "/n/main#chat-chat" || n.Lasts != keptNotices ||
		!strings.HasPrefix(n.Text, "Result It works. More words.") || !strings.HasSuffix(n.Text, "…") || len(n.Text) > noticeBytes+3 {
		t.Errorf("%+v", n)
	}
	// Only once, when nothing waits any more.
	none(t, s, sent)
}

func TestTheOwnerHearsNothingThatTheySee(t *testing.T) {
	for name, act := range map[string]func(s *Service, mux http.Handler, let chan string){
		"the answer is on a page in front of them": func(s *Service, mux http.Handler, let chan string) {
			s.seenTimeout = 50 * time.Millisecond
			long(t, s, "first")
			let <- "Answer"
			followed(t, mux, "first")
			call(t, mux, "PUT", "/api/ai/runs/first/seen", nil, 204)
		},
		"they stopped it": func(s *Service, mux http.Handler, _ chan string) {
			long(t, s, "first")
			call(t, mux, "DELETE", "/api/ai/runs/first", nil, 204)
		},
		"they stopped it just after its end": func(s *Service, mux http.Handler, let chan string) {
			s.seenTimeout = 50 * time.Millisecond
			long(t, s, "first")
			let <- "Answer"
			followed(t, mux, "first")
			call(t, mux, "DELETE", "/api/ai/runs/first", nil, 204)
		},
	} {
		t.Run(name, func(t *testing.T) {
			s, _, mux, let, asked := queue(t)
			sent := noticed(s)
			call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
			eventually(t, "it did not begin", func() bool { return len(asked()) == 1 })
			act(s, mux, let)
			eventually(t, "it did not end", func() bool {
				s.mu.Lock()
				defer s.mu.Unlock()
				return len(s.active) == 0
			})
			if name != "they stopped it" {
				time.Sleep(60 * time.Millisecond)
			}
			none(t, s, sent)
		})
	}
}

func TestTheOwnerHearsOfAnAnswerInAPageThatTheyLeft(t *testing.T) {
	s, _, mux, let, _ := queue(t)
	sent := noticed(s)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	let <- "Answer"
	followed(t, mux, "first")
	if n := heard(t, sent); n.Text != "Answer" {
		t.Errorf("%+v", n)
	}
}

func TestTheOwnerHearsOfAnError(t *testing.T) {
	s, _, mux, let, _ := queue(t)
	sent := noticed(s)
	q := firstMessage()
	q.DocumentID, q.BaseRevision, q.Text, q.Hash, q.Prompt = "", 0, "", hashOf(""), "What is **this**?"
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	long(t, s, "first")
	let <- "" // One is for the name of the chat.
	let <- ""
	if n := heard(t, sent); n.Title != "What is this?" || n.Path != "/chat/chat" || !strings.Contains(n.Text, "400") {
		t.Errorf("%+v", n)
	}
}

func TestTheOwnerHearsOfAQuestion(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if in.Messages[len(in.Messages)-1].Role != "user" {
			sendChunks(w, "Done.")
			return
		}
		made := toolCall{ID: "c1", Type: "function"}
		made.Function.Name, made.Function.Arguments = "Tracker__create_issue", `{}`
		sendCalls(w, []toolCall{made})
	})
	withTracker(t, s)
	askFirst(t, mux)
	sent := noticed(s)
	s.ownerTimeout = 2 * time.Minute
	call(t, mux, "POST", "/api/ai/runs", mentioning("alone", "Tracker"), 200)
	n := heard(t, sent)
	if n.Lasts != 2*time.Minute || n.Text != "The assistant asks whether it may use “create_issue” of Tracker. It waits 2 minutes." {
		t.Errorf("%+v", n)
	}
}

// noticedAfterRestart are the notices of the next start of the server.
func noticedAfterRestart(t *testing.T, s *Service, store *vault.Store) chan Notice {
	t.Helper()
	next, err := New(settingsFor(s.Config().Endpoint), store)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(next.Close)
	sent := noticed(next)
	if err := next.Resume(); err != nil {
		t.Fatal(err)
	}
	return sent
}

func TestTheOwnerHearsOfARunThatCannotGoOnAfterARestart(t *testing.T) {
	for name, one := range map[string]struct {
		before func(t *testing.T, s *Service, store *vault.Store)
		text   string
	}{
		"the note is gone": {func(t *testing.T, _ *Service, store *vault.Store) {
			changedByOwner(t, store, vault.Operation{Kind: "trash", EntityID: "main"})
		}, errTrashed.Error()},
		"it stopped the server": {func(t *testing.T, s *Service, _ *vault.Store) {
			if _, err := s.db.Exec(`UPDATE ai_runs SET attempts=?`, maxAttempts); err != nil {
				t.Fatal(err)
			}
		}, errCrashed.Error()},
	} {
		t.Run(name, func(t *testing.T) {
			s, store, mux, _, asked := queue(t)
			call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
			eventually(t, "it did not begin", func() bool { return len(asked()) == 1 })
			s.Close()
			one.before(t, s, store)
			if n := heard(t, noticedAfterRestart(t, s, store)); n.Title != "Main" || n.Path != "/n/main#chat-chat" || n.Text != one.text {
				t.Errorf("%+v", n)
			}
		})
	}
}

func TestTheOwnerHearsOfChangesThatWereLeftAndDoNotFit(t *testing.T) {
	s, store, mux := fixture(t, script(t, `trash {"id":"Other.md"}`))
	runEvents(t, mux, snapshot("late", "one two"))
	s.Close()
	changedByOwner(t, store, vault.Operation{Kind: "edit", EntityID: "other", BaseText: new("not attached"), Text: "still needed"})
	if n := heard(t, noticedAfterRestart(t, s, store)); n.Path != "/n/main#chat-late" || n.Text != "Changes skipped. Nothing was applied. Other.md changed at the same time." {
		t.Errorf("%+v", n)
	}
}

func TestTheOwnerHearsThatAPictureIsNotInTheNote(t *testing.T) {
	paint := make(chan bool)
	s, store, mux := studioFixture(t, nil, func(string, []byte) []byte { <-paint; return pngOf(t, 4, 4) })
	s.takeTimeout = time.Millisecond
	sent := noticed(s)
	call(t, mux, "POST", "/api/ai/runs", into("lake"), 200)
	long(t, s, "lake")
	changedByOwner(t, store, vault.Operation{Kind: "trash", EntityID: "main"})
	paint <- true
	if n := heard(t, sent); n.Text != "Changes skipped. Nothing was applied. Main.md is gone." {
		t.Errorf("%+v", n)
	}
}

// A page behind another window sent the message that waited. Its answer is the last one.
func TestTheOwnerHearsOnlyOfTheLastAnswer(t *testing.T) {
	s, _, mux, let, asked := queue(t)
	s.takeTimeout = 100 * time.Millisecond
	sent := noticed(s)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
	let <- "First answer"
	followed(t, mux, "first")
	call(t, mux, "POST", "/api/ai/runs", waited("second"), 200)
	eventually(t, "the second did not begin", func() bool { return len(asked()) == 2 })
	eventually(t, "the first did not end", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.runs["first"].passed
	})
	let <- "Second answer"
	if n := heard(t, sent); n.Text != "Second answer" {
		t.Errorf("%+v", n)
	}
	none(t, s, sent)
}

func TestAQuestionIsNotToldAfterStop(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		sendTool(w, "c1", "Tracker__create_issue", "{}")
	})
	withTracker(t, s)
	askFirst(t, mux)
	sent := noticed(s)
	s.seenTimeout = 100 * time.Millisecond
	call(t, mux, "POST", "/api/ai/runs", mentioning("alone", "Tracker"), 200)
	eventually(t, "no question", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.runs["alone"].allow != nil
	})
	call(t, mux, "DELETE", "/api/ai/runs/alone", nil, 204)
	time.Sleep(150 * time.Millisecond)
	none(t, s, sent)
}
