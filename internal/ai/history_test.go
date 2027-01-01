package ai

import (
	"encoding/json/v2"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestHistoryUpgrade(t *testing.T) {
	s, _, _ := fixture(t, nil)
	// Reproduce a database from before numbered references, proposed changes, activity
	// and versions.
	if _, err := s.db.Exec(`ALTER TABLE ai_turns DROP COLUMN passages;
 ALTER TABLE ai_turns DROP COLUMN outcome;
 ALTER TABLE ai_turns DROP COLUMN activity;
 ALTER TABLE ai_turns DROP COLUMN parent;
 INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished,calls)
 VALUES ('old','main','chat','question','reply',1,2,'[]'),('other','main','elsewhere','x','y',1,2,'[]'),
 ('new','main','chat','next','reply',3,4,'[{"server":"Tracker","tool":"list","arguments":"{}","status":"done"}]')`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := openHistory(s.db); err != nil {
			t.Fatal(err)
		}
	}
	chats, err := s.conversations(t.Context(), "main", "", -1, 0)
	if err != nil || len(chats) != 2 || len(chats[0].Messages) != 4 || chats[0].Messages[0].Text != "question" || chats[0].Messages[1].Text != "reply" || len(chats[0].Messages[0].Passages) != 0 {
		t.Fatalf("previous chat unavailable: %+v %v", chats, err)
	}
	if last := chats[0].Messages[2:]; last[0].After != nil || len(last[1].Activity) != 1 || last[1].Activity[0].Server.Tool != "list" {
		t.Fatalf("%+v", last)
	}
	if turns, _, _, err := s.prior(t.Context(), "new", "synthetic-model", false); err != nil || len(turns) != 2 || turns[0].id != "old" {
		t.Fatal(turns, err)
	}
}

func TestVersionsOfAMessage(t *testing.T) {
	var said string
	s, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		said = in.said()
		sendChunks(w, "answer to "+in.Instruction)
	})
	send := func(id, prompt string, after *string) RunEvent {
		t.Helper()
		q := snapshot(id, "one two")
		q.ConversationID, q.Prompt, q.After = "chat", prompt, after
		_, final := runEvents(t, mux, q)
		return final
	}
	first, none := "first", ""
	send("first", "one", nil)
	send("second", "two", nil)
	send("edited", "two and a half", &first)
	if strings.Contains(said, "answer to two") || !strings.Contains(said, "answer to one") {
		t.Error("the model gets only what is before the message in its version", said)
	}
	send("third", "three", nil)
	if !strings.Contains(said, "two and a half") || strings.Contains(said, "answer to two\"") {
		t.Error("the chat goes on from its latest version", said)
	}
	send("start", "zero", &none)
	if strings.Contains(said, "answer to") {
		t.Error(said)
	}
	var follows []string
	for _, m := range messagesOf(t, mux) {
		if m.Author == "user" && m.After != nil {
			follows = append(follows, m.ID+" "+*m.After)
		}
	}
	if want := []string{"edited-user first-ai", "start-user "}; !reflect.DeepEqual(follows, want) {
		t.Error(follows)
	}
	other := "nobody"
	q := snapshot("lost", "one two")
	q.ConversationID, q.After = "chat", &other
	call(t, mux, "POST", "/api/ai/runs", q, 409)
	if turns, _, _, err := s.prior(t.Context(), "third", "synthetic-model", false); err != nil || len(turns) != 3 || turns[1].id != "edited" {
		t.Fatal(turns, err)
	}
}

// The owner can compare what an answer changed, once the browser made the change.
func TestEditsOfAnswers(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if in.Instruction == "Resize" {
			sendTool(w, "size", "resize_block", `{"id":"Main.md","expectedText":"![[two.png]]","width":300,"finalReply":"Smaller"}`)
			return
		}
		sendTool(w, "edit", "patch_note", `{"id":"Main.md","finalReply":"Reworded","edits":[{"expectedText":"two","replacement":"three"}]}`)
	})
	comment(t, store, vault.Thread{ID: "passage", From: 4, To: 7, Quote: "two", Messages: []vault.Message{{ID: "1", Author: "user", Text: "Explain"}}})
	edits := func() (made AnswerEdits) {
		if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat/edits", nil, 200), &made); err != nil {
			t.Fatal(err)
		}
		return made
	}
	comment := snapshot("comment", "one two")
	comment.ThreadID, comment.Selection = "passage", &Selection{From: 4, To: 7, Quote: "two"}
	size := snapshot("size", "one ![[two.png]]")
	size.Prompt = "Resize"
	for _, q := range []RunRequest{comment, snapshot("page", "one two"), snapshot("stale", "one two"), size} {
		if _, e := runEvents(t, mux, q); e.Error != "" || len(e.Edits) != 1 {
			t.Fatalf("%s: %+v", q.ID, e)
		}
	}
	if made := edits(); len(made) != 0 {
		t.Errorf("nothing is confirmed yet: %+v", made)
	}
	for id, outcome := range map[string]Outcome{"comment": OutcomeApplied, "page": OutcomePartial, "stale": OutcomeSkipped, "size": OutcomeApplied} {
		call(t, mux, "PUT", "/api/ai/runs/"+id+"/outcome", EditOutcome{outcome}, 200)
	}
	edit := []ProposedEdit{{From: 4, To: 7, Expected: "two", Replacement: "three"}}
	if made := edits(); !reflect.DeepEqual(made, AnswerEdits{"comment-ai": edit}) {
		t.Errorf("%+v", made)
	}
	// What was done for an answer is there too, but not a change that was not made.
	var did AnswerActivity
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat/activity", nil, 200), &did); err != nil {
		t.Fatal(err)
	}
	if one := did["comment-ai"]; len(one) != 1 || one[0].Path != "Main.md" || !reflect.DeepEqual(one[0].Changes, []TextChange{{"one two", "one three"}}) {
		t.Errorf("%+v", did)
	}
	if did["page-ai"] != nil {
		t.Error("an answer in the chat comes with its own")
	}
	// An answer in the chat has them in the list of what it did.
	var chats []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats); err != nil {
		t.Fatal(err)
	}
	changes := map[string][]TextChange{}
	for _, chat := range chats {
		for _, m := range chat.Messages {
			for _, one := range m.Activity {
				if one.Changes != nil {
					changes[m.ID] = one.Changes
				}
			}
		}
	}
	if want := map[string][]TextChange{"page-ai": {{"one two", "one three"}}}; !reflect.DeepEqual(changes, want) {
		t.Errorf("%+v", changes)
	}
	// The messages of a comment are in its thread, not in the chat.
	if got := string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)); strings.Contains(got, "comment-ai") || !strings.Contains(got, "page-ai") {
		t.Error(got)
	}
	call(t, mux, "GET", "/api/files/none/chat/edits", nil, 404)
	call(t, mux, "GET", "/api/files/none/chat/activity", nil, 404)
}
