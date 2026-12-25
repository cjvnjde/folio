package ai

import (
	"crypto/sha256"
	"encoding/json/v2"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"

	"folio/internal/vault"
)

// inOwnChat is a message in a chat without a note.
func inOwnChat(id, chat, prompt string) RunRequest {
	return RunRequest{ID: id, ConversationID: chat, Hash: fmt.Sprintf("%x", sha256.Sum256(nil)), Prompt: prompt}
}

func chatsOf(t *testing.T, mux http.Handler, query string) ChatList {
	t.Helper()
	var list ChatList
	if err := json.Unmarshal(call(t, mux, "GET", "/api/ai/chats"+query, nil, 200), &list); err != nil {
		t.Fatal(err)
	}
	return list
}

func titlesOf(list ChatList) []string {
	titles := []string{}
	for _, c := range list.Chats {
		titles = append(titles, c.Title)
	}
	return titles
}

func ownChatOf(t *testing.T, mux http.Handler, id string) Conversation {
	t.Helper()
	var chat Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/ai/chats/"+id, nil, 200), &chat); err != nil {
		t.Fatal(err)
	}
	return chat
}

func TestAChatOfItsOwn(t *testing.T) {
	var last providerInput
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		last = in
		if in.Instruction == "Write it down" && len(in.Messages) == 4 {
			sendTool(w, "1", "create_note", `{"path":"Films.md","text":"# Films\n","finalReply":"Done."}`)
			return
		}
		sendChunks(w, "answer to "+in.Instruction)
	})
	news, leave := s.WatchChats()
	defer leave()
	if chat := ownChatOf(t, mux, "films"); chat.ID != "films" || chat.Messages == nil || len(chat.Messages) != 0 {
		t.Error("a new chat is empty", chat)
	}
	if _, final := runEvents(t, mux, inOwnChat("q1", "films", "Slow films?")); final.Error != "" {
		t.Fatal(final.Error)
	}
	if last.Document != "" || last.Page != "" || last.Editable != nil || last.offers("resize_block") || !last.offers("remember") || !last.offers("create_note") {
		t.Errorf("a chat of its own has no page: %+v", last.input)
	}
	eventually(t, "the chat got no name", func() bool { return ownChatOf(t, mux, "films").Title == "Name of Slow films?" })
	select {
	case <-news:
	default:
		t.Error("nobody heard of the chat")
	}

	q := inOwnChat("q2", "films", "Write it down")
	q.OpenID = "main"
	if _, final := runEvents(t, mux, q); final.Reply != "Done." || len(final.Actions) != 1 {
		t.Fatalf("%+v", final)
	}
	if last.Document == "" || last.Page != "/n/main" || last.Editable != nil || !strings.Contains(last.said(), "answer to Slow films?") {
		t.Errorf("the note beside the chat, or the chat before: %+v", last.input)
	}
	call(t, mux, "POST", "/api/ai/runs/q2/changes", ChangesClaim{}, 200)
	if got := read(t, store, "Films.md").Text; got != "# Films\n" {
		t.Error("the note of the chat was not saved", got)
	}
	if chat := ownChatOf(t, mux, "films"); len(chat.Messages) != 4 || chat.Title != "Name of Slow films?" {
		t.Errorf("%+v", chat)
	}
	q = inOwnChat("q3", "films", "And now?")
	q.OpenID = "gone"
	if _, final := runEvents(t, mux, q); final.Error != "" || last.Document != "" {
		t.Error("a note that is gone is left out", final.Error, last.Document)
	}
}

func TestAChatOfItsOwnHasNothingOfAPage(t *testing.T) {
	_, _, mux := fixture(t, nil)
	for name, change := range map[string]func(*RunRequest){
		"text":      func(q *RunRequest) { q.Text = "one" },
		"revision":  func(q *RunRequest) { q.BaseRevision = 1 },
		"selection": func(q *RunRequest) { q.Selection = &Selection{To: 1, Quote: "o"} },
		"passages":  func(q *RunRequest) { q.Passages = []Passage{{ID: 1, To: 1, Quote: "o"}} },
		"thread":    func(q *RunRequest) { q.ThreadID, q.ConversationID = "thread", "" },
		"open":      func(q *RunRequest) { q.OpenID = "../x" },
	} {
		q := inOwnChat("bad-"+name, "chat", "Hello")
		change(&q)
		call(t, mux, "POST", "/api/ai/runs", q, 400)
	}
	q := snapshot("both", "one two")
	q.OpenID = "main"
	call(t, mux, "POST", "/api/ai/runs", q, 400)
}

func TestTheListOfChats(t *testing.T) {
	wait := make(chan struct{})
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if in.Instruction == "wait" {
			<-wait
		}
		sendChunks(w, "Наступний фільм: Солярис, and a long answer about "+in.Instruction+strings.Repeat(" with many words", 20))
	})
	defer close(wait)
	addNotes(t, store, map[string]string{"Trips/Rome.md": "Rome"})
	ask := func(q RunRequest) {
		t.Helper()
		if _, final := runEvents(t, mux, q); final.Error != "" {
			t.Fatal(final.Error)
		}
	}
	q := snapshot("a1", "one two")
	q.ConversationID, q.Prompt = "a", "\n First line \nsecond"
	ask(q)
	q = snapshot("b1", "Rome")
	q.DocumentID, q.ConversationID, q.Prompt = "Trips-Rome-md", "b", "Trains"
	ask(q)
	ask(inOwnChat("c1", "c", "Bikes"))
	eventually(t, "the chat got no name", func() bool { return ownChatOf(t, mux, "c").Title != "" })

	if got := titlesOf(chatsOf(t, mux, "")); !reflect.DeepEqual(got, []string{"Name of Bikes", "Trains", "First line"}) {
		t.Error("the latest is first", got)
	}
	if got := titlesOf(chatsOf(t, mux, "?own")); !reflect.DeepEqual(got, []string{"Name of Bikes"}) {
		t.Error("only those without a note", got)
	}
	if got := chatsOf(t, mux, "?limit=1&offset=1"); !reflect.DeepEqual(titlesOf(got), []string{"Trains"}) || !got.More {
		t.Error(got)
	}
	if got := chatsOf(t, mux, "?limit=2&offset=9"); len(got.Chats) != 0 || got.More {
		t.Error(got)
	}
	call(t, mux, "GET", "/api/ai/chats?limit=x", nil, 400)
	call(t, mux, "GET", "/api/ai/chats?offset=-1", nil, 400)

	for search, want := range map[string][]string{
		"BIKES name":      {"Name of Bikes"},
		"rome":            {"Trains"},
		"солярис trains":  {"Trains"},
		"second":          {"First line"},
		"bikes trains":    {},
		"nothing of this": {},
	} {
		if got := titlesOf(chatsOf(t, mux, "?search="+url.QueryEscape(search))); !reflect.DeepEqual(got, want) {
			t.Errorf("search %q: %v", search, got)
		}
	}
	if got := chatsOf(t, mux, "?search=about+bikes").Chats[0].Excerpt; !strings.HasPrefix(got, "…фільм: Солярис, and a long answer about Bikes with many words") || !strings.HasSuffix(got, " many…") {
		t.Error("excerpt", got)
	}
	for text, want := range map[string]string{"": "", "slow films": "Slow films", "повільні фільми": "Повільні фільми", "3 films": "3 films"} {
		if got := capital(text); got != want {
			t.Errorf("%q: %q", text, got)
		}
	}
	if got := linkTarget.ReplaceAllString("See [Two films](/Two%20films.md), ![a poster](<a b.png>) and [x] (y)", "$1"); got != "See Two films, a poster and [x] (y)" {
		t.Error("a link shows its text", got)
	}
	if got := chatsOf(t, mux, "?search=rome").Chats[0].Excerpt; got != "" {
		t.Error("the name of the note says it already", got)
	}

	call(t, mux, "POST", "/api/ai/runs", inOwnChat("d1", "d", "wait"), 200)
	eventually(t, "the chat is not in the list", func() bool { return len(chatsOf(t, mux, "?own").Chats) == 2 })
	if first := chatsOf(t, mux, "").Chats[0]; first.ID != "d" || first.Title != "wait" || !first.Running {
		t.Errorf("a chat shows from its first message on: %+v", first)
	}
	if err := trash(store, "Trips-Rome-md"); err != nil {
		t.Fatal(err)
	}
	if got := titlesOf(chatsOf(t, mux, "")); !reflect.DeepEqual(got, []string{"wait", "Name of Bikes", "First line"}) {
		t.Error("a chat in the trash can't be opened", got)
	}
}

func trash(store *vault.Store, id string) error {
	_, err := store.Apply(vault.Operation{Kind: vault.OpKindTrash, EntityID: id, BaseRevision: 1, DeviceID: "trash-" + id, DeviceSequence: 1, OpID: "trash-" + id})
	return err
}

func TestAChatCanBeRenamedAndDeleted(t *testing.T) {
	started, wait := make(chan struct{}, 1), make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Instruction == "wait" {
			started <- struct{}{}
			select {
			case <-wait:
			case <-r.Context().Done():
			}
		}
		sendChunks(w, "fine")
	})
	defer close(wait)
	names := func() (n int) {
		t.Helper()
		if err := s.db.QueryRow(`SELECT COUNT(*) FROM ai_chats`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	q := snapshot("n1", "one two")
	q.ConversationID, q.Prompt = "note", "About the note"
	runEvents(t, mux, q)
	call(t, mux, "PUT", "/api/ai/chats/note", ChatTitle{"  A \n better  name "}, 204)
	if got := titlesOf(chatsOf(t, mux, "")); !reflect.DeepEqual(got, []string{"A better name"}) {
		t.Error(got)
	}
	var chats []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats); err != nil || chats[0].Title != "A better name" {
		t.Error(chats, err)
	}
	call(t, mux, "PUT", "/api/ai/chats/note", ChatTitle{" "}, 204)
	if got := titlesOf(chatsOf(t, mux, "")); !reflect.DeepEqual(got, []string{"About the note"}) || names() != 0 {
		t.Error(got)
	}
	call(t, mux, "PUT", "/api/ai/chats/nobody", ChatTitle{"x"}, 404)

	runEvents(t, mux, inOwnChat("o1", "own", "Hello"))
	eventually(t, "the chat got no name", func() bool { return names() == 1 })
	call(t, mux, "POST", "/api/ai/runs", inOwnChat("o2", "own", "wait"), 200)
	<-started
	call(t, mux, "DELETE", "/api/ai/chats/own", nil, 204)
	if got := titlesOf(chatsOf(t, mux, "")); !reflect.DeepEqual(got, []string{"About the note"}) || names() != 0 {
		t.Error("the chat, its name or its answer is still there", got)
	}
	if chat := ownChatOf(t, mux, "own"); len(chat.Messages) != 0 {
		t.Error(chat)
	}

	// What is deleted for good leaves no name of a chat behind.
	call(t, mux, "PUT", "/api/ai/chats/note", ChatTitle{"Private"}, 204)
	if err := trash(store, "main"); err != nil {
		t.Fatal(err)
	}
	if err := store.ClearTrash(); err != nil || names() != 0 {
		t.Error(err, names())
	}
}
