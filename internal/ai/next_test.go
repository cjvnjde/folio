package ai

import (
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/vault"
)

// queue has a chat about Main.md, "one two", whose answers wait until they are let go.
func queue(t *testing.T) (s *Service, store *vault.Store, mux http.Handler, let chan string, asked func() []providerInput) {
	t.Helper()
	let = make(chan string, 10)
	seen := make(chan providerInput, 10)
	s, store, mux = studioFixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		seen <- in
		select {
		case answer := <-let:
			if answer == "" {
				http.Error(w, "no", http.StatusBadRequest)
				return
			}
			sendChunks(w, answer)
		case <-r.Context().Done():
		}
	}, nil)
	s.takeTimeout = time.Millisecond
	var all []providerInput
	return s, store, mux, let, func() []providerInput {
		for {
			select {
			case in := <-seen:
				all = append(all, in)
			default:
				return all
			}
		}
	}
}

func firstMessage() RunRequest {
	q := snapshot("first", "one two")
	q.ConversationID = "chat"
	return q
}

// second waits for the first message. It was made of two and quotes a word.
func second() RunRequest {
	return RunRequest{
		ID: "second", Joined: []string{"second", "third"}, DocumentID: "main", ConversationID: "chat", Now: "2026-12-26T09:00:00+05:00",
		Prompt: "What is @quote:1?\n\nIn short", Passages: []Passage{{ID: 1, From: 4, To: 7, Quote: "two"}, {ID: 2, Quote: "words of a file", File: "other"}},
	}
}

// waited is what a browser sends when these messages waited.
func waited(ids ...string) RunRequest {
	q := snapshot(ids[0], "one two")
	q.ConversationID, q.Joined = "chat", ids
	return q
}

func turnsOf(t *testing.T, mux http.Handler) (list []ChatMessage) {
	t.Helper()
	var chats []Conversation
	decode(t, call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats)
	if len(chats) > 1 {
		t.Fatalf("%+v", chats)
	}
	for _, chat := range chats {
		list = chat.Messages
	}
	return list
}

func TestAMessageThatWaitsGoesOutWithoutABrowser(t *testing.T) {
	_, store, mux, let, asked := queue(t)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
	// The note changed before its turn came.
	if _, err := store.Apply(vault.Operation{Kind: "edit", OpID: "edit", EntityID: "main", DeviceID: "edit", DeviceSequence: 1, BaseRevision: 1, BaseText: new("one two"), Text: "Zero 🌱 one two"}); err != nil {
		t.Fatal(err)
	}
	let <- "First answer"
	let <- "Second answer"
	eventually(t, "it did not go out", func() bool { return len(turnsOf(t, mux)) == 4 })
	in := asked()[1]
	if *in.Editable.Text != "two" || len(in.Parts) != 1 || !strings.HasSuffix(in.Now, "+05:00") || strings.Contains(in.Now, "2026-12-26T09:00:00") {
		t.Errorf("%+v %s", in.Editable, in.Now)
	}
	messages := turnsOf(t, mux)
	if messages[2].Text != second().Prompt || messages[3].Text != "Second answer" || messages[2].Passages[0].From != 12 ||
		!slices.Equal(messages[2].Joined, []string{"second", "third"}) || messages[0].Joined != nil {
		t.Errorf("%+v", messages)
	}
	// A browser that was asleep sends it as well. It gets to know that it is there.
	late := waited("second", "third", "fourth")
	var started RunStarted
	if decode(t, call(t, mux, "POST", "/api/ai/runs", late, 200), &started); !slices.Equal(started.Sent, []string{"second", "third"}) {
		t.Errorf("it would go out twice: %v", started.Sent)
	}
	call(t, mux, "POST", "/api/ai/runs", snapshot("second", "one two"), 409)
	call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 404)
}

func TestAMessageWaitsForAnotherChatAfterAFailedAnswer(t *testing.T) {
	s, _, mux, let, _ := queue(t)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	let <- ""
	if final := followed(t, mux, "first"); final.Error == "" {
		t.Fatal("it did not fail")
	}
	call(t, mux, "POST", "/api/ai/runs", snapshot("other", "one two"), 200)
	call(t, mux, "PUT", "/api/ai/runs/other/next", second(), 204)
	let <- "Other answer"
	let <- "Second answer"
	followed(t, mux, "other")
	eventually(t, "it did not go out", func() bool {
		var n int
		return s.db.QueryRow(`SELECT count(*) FROM ai_turns WHERE request_id='second'`).Scan(&n) == nil && n == 1
	})
}

func TestABrowserSendsItself(t *testing.T) {
	s, _, mux, let, asked := queue(t)
	s.takeTimeout = time.Minute
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
	let <- "First answer"
	followed(t, mux, "first")
	for range 2 { // The first answer can get lost.
		var started RunStarted
		if decode(t, call(t, mux, "POST", "/api/ai/runs", waited("second"), 200), &started); started.Sent != nil || s.hasNext("first") {
			t.Error("the server has it too")
		}
	}
	let <- "Second answer"
	followed(t, mux, "second")
	if n := len(asked()); n != 2 {
		t.Errorf("asked %d times", n)
	}
}

func TestWhatWaitsDoesNotOvertakeAnotherMessage(t *testing.T) {
	s, _, mux, let, asked := queue(t)
	s.takeTimeout = 100 * time.Millisecond
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
	let <- "First answer"
	followed(t, mux, "first")
	call(t, mux, "POST", "/api/ai/runs", waited("third"), 200)
	eventually(t, "it still waits", func() bool { return !s.hasNext("first") && len(asked()) == 2 })
	let <- "Third answer"
	eventually(t, "no answer", func() bool { return len(turnsOf(t, mux)) == 4 })
	s.Close()
	if n := len(asked()); n != 2 {
		t.Errorf("asked %d times", n)
	}
}

func TestWhatWaitsStaysAfterAnErrorOrWhenItIsRemoved(t *testing.T) {
	for name, end := range map[string]func(mux http.Handler, let chan string){
		"failed":  func(_ http.Handler, let chan string) { let <- "" },
		"stopped": func(mux http.Handler, _ chan string) { call(t, mux, "DELETE", "/api/ai/runs/first", nil, 204) },
		"removed": func(mux http.Handler, let chan string) {
			call(t, mux, "DELETE", "/api/ai/runs/first/next", nil, 204)
			let <- "First answer"
		},
		"deleted": func(mux http.Handler, _ chan string) { call(t, mux, "DELETE", "/api/ai/chats/chat", nil, 204) },
	} {
		t.Run(name, func(t *testing.T) {
			s, _, mux, let, asked := queue(t)
			call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
			call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
			eventually(t, "it did not begin", func() bool { return len(asked()) == 1 })
			end(mux, let)
			eventually(t, "it still waits", func() bool {
				s.mu.Lock()
				defer s.mu.Unlock()
				return s.runs["first"].passed && len(s.active) == 0
			})
			if s.hasNext("first") || len(asked()) > 1 {
				t.Error("it went out")
			}
		})
	}
}

func TestWhatWaitsGoesOutAfterARestart(t *testing.T) {
	s, store, mux, let, _ := queue(t)
	s.takeTimeout = time.Minute
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
	let <- "First answer"
	followed(t, mux, "first")
	let <- "Second answer"
	_, mux = restarted(t, s, store)
	eventually(t, "it did not go out", func() bool { return len(turnsOf(t, mux)) == 4 })
}

// The message builds on changes that could not be made, or that the owner didn't want.
func TestWhatWaitsStaysWithoutTheChangesBeforeIt(t *testing.T) {
	for name, end := range map[string]func(t *testing.T, s *Service, store *vault.Store, mux http.Handler) *Service{
		"after a restart": func(t *testing.T, s *Service, store *vault.Store, _ http.Handler) *Service {
			changedByOwner(t, store, vault.Operation{Kind: "trash", EntityID: "main"})
			next, _ := restarted(t, s, store)
			return next
		},
		"after Stop": func(t *testing.T, s *Service, _ *vault.Store, mux http.Handler) *Service {
			call(t, mux, "DELETE", "/api/ai/runs/first", nil, 204)
			return s
		},
	} {
		t.Run(name, func(t *testing.T) {
			var asked atomic.Int32
			on := make(chan struct{})
			change := script(t, `patch_note {"id":"Main.md","edits":[{"expectedText":"two","replacement":"three"}],"finalReply":"Done."}`)
			s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
				asked.Add(1)
				<-on
				change(w, r, in)
			})
			call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
			call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
			close(on)
			followed(t, mux, "first")
			before := asked.Load()
			s = end(t, s, store, mux)
			if s.hasNext("first") {
				t.Error("it still waits on the server")
			}
			s.Close() // waits for all that goes on
			if asked.Load() != before || outcomes(t, s, "first") != OutcomeSkipped {
				t.Errorf("%s, and it went out", outcomes(t, s, "first"))
			}
		})
	}
}

func TestAMessageWaitsOnlyAsAWholeOne(t *testing.T) {
	s, store, mux, let, asked := queue(t)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	for name, change := range map[string]func(*RunRequest){
		"its own ID":     func(q *RunRequest) { q.Joined = []string{"third"} },
		"the others":     func(q *RunRequest) { q.Joined = nil },
		"a valid ID":     func(q *RunRequest) { q.Joined = []string{"second", "../"} },
		"a chat":         func(q *RunRequest) { q.ConversationID = "" },
		"a message":      func(q *RunRequest) { q.Prompt = " " },
		"no text":        func(q *RunRequest) { q.Text = "one two" },
		"no other place": func(q *RunRequest) { q.ThreadID, q.ConversationID = "thread", "" },
	} {
		q := second()
		change(&q)
		t.Log(name)
		call(t, mux, "PUT", "/api/ai/runs/first/next", q, 400)
	}
	call(t, mux, "PUT", "/api/ai/runs/unknown/next", second(), 404)
	q := waited("other")
	q.ID = "another"
	call(t, mux, "POST", "/api/ai/runs", q, 400)

	// What it is about is gone, so the owner has to look at it.
	call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
	if _, err := store.Apply(vault.Operation{Kind: "edit", OpID: "edit", EntityID: "main", DeviceID: "edit", DeviceSequence: 1, BaseRevision: 1, BaseText: new("one two"), Text: "one"}); err != nil {
		t.Fatal(err)
	}
	let <- "First answer"
	eventually(t, "it still waits", func() bool { return !s.hasNext("first") && len(turnsOf(t, mux)) == 2 })
	s.Close()
	if len(asked()) > 1 {
		t.Error("it went out")
	}
}

// The answer is there when the server stops. What waited for it must not be taken then,
// because nothing starts any more.
func TestAMessageWaitsForTheNextStart(t *testing.T) {
	s, _, mux, _, asked := queue(t)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	call(t, mux, "PUT", "/api/ai/runs/first/next", second(), 204)
	eventually(t, "it did not begin", func() bool { return len(asked()) == 1 })
	s.Close()
	for range 20 {
		if !s.passOn(&run{}, "first", false) || !s.hasNext("first") {
			t.Fatal("it is gone")
		}
	}
}

// edited is another version of the second message of the chat.
func edited(id string, after string) RunRequest {
	q := snapshot(id, "one two")
	q.ConversationID, q.After = "chat", &after
	return q
}

func TestVersionsOfAChatAreAnsweredAtTheSameTime(t *testing.T) {
	s, store, mux, let, asked := queue(t)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	let <- "First answer"
	followed(t, mux, "first")
	// One goes on without saying what it follows, another changes the first message.
	plain := snapshot("plain", "one two")
	plain.ConversationID = "chat"
	call(t, mux, "POST", "/api/ai/runs", plain, 200)
	eventually(t, "it was not asked", func() bool { return len(asked()) == 2 })
	call(t, mux, "POST", "/api/ai/runs", edited("version", ""), 200)
	eventually(t, "it has to wait", func() bool { return len(asked()) == 3 })
	after := map[string]string{}
	for _, r := range runs(t, mux) {
		after[r.ID] = *r.After
	}
	if after["plain"] != "first" || after["version"] != "" {
		t.Errorf("%+v", after)
	}

	// What waits for the one doesn't wait for the other.
	waits := waited("waits")
	waits.Text, waits.Hash, waits.BaseRevision, waits.After = "", "", 0, new("version")
	call(t, mux, "PUT", "/api/ai/runs/version/next", waits, 204)
	s, mux = restarted(t, s, store)
	s.takeTimeout = time.Millisecond
	let <- "An answer"
	let <- "An answer"
	let <- "An answer"
	eventually(t, "not all have an answer", func() bool { return len(turnsOf(t, mux)) == 8 })
	rows, err := s.db.Query(`SELECT request_id,parent FROM ai_turns`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	parents := map[string]string{}
	for rows.Next() {
		var id, parent string
		if err := rows.Scan(&id, &parent); err != nil {
			t.Fatal(err)
		}
		parents[id] = parent
	}
	if parents["plain"] != "first" || parents["version"] != "" || parents["waits"] != "version" {
		t.Errorf("%+v", parents)
	}
}

func TestAFailedVersionStaysUntilOneTakesItsPlace(t *testing.T) {
	_, _, mux, let, _ := queue(t)
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	let <- "First answer"
	followed(t, mux, "first")
	for _, q := range []RunRequest{edited("one", "first"), edited("two", "")} {
		call(t, mux, "POST", "/api/ai/runs", q, 200)
		let <- ""
		if final := followed(t, mux, q.ID); final.Error == "" {
			t.Fatal("it did not fail")
		}
	}
	failed := func() (ids []string) {
		for _, r := range runs(t, mux) {
			ids = append(ids, r.ID)
		}
		return ids
	}
	if ids := failed(); !slices.Equal(ids, []string{"one", "two"}) {
		t.Errorf("%v", ids)
	}
	call(t, mux, "POST", "/api/ai/runs", edited("three", "first"), 200)
	let <- "Third answer"
	followed(t, mux, "three")
	if ids := failed(); !slices.Equal(ids, []string{"two"}) {
		t.Errorf("%v", ids)
	}
}
