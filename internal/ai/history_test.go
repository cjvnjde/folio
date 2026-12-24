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
	// Reproduce a database from before numbered references and proposed changes.
	if _, err := s.db.Exec(`ALTER TABLE ai_turns DROP COLUMN passages;
 ALTER TABLE ai_turns DROP COLUMN outcome;
 INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished)
 VALUES ('old','main','chat','question','reply',1,2)`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := openHistory(s.db); err != nil {
			t.Fatal(err)
		}
	}
	chats, err := s.conversations(t.Context(), "main", -1, 0)
	if err != nil || len(chats) != 1 || len(chats[0].Messages) != 2 || chats[0].Messages[0].Text != "question" || chats[0].Messages[1].Text != "reply" || len(chats[0].Messages[0].Passages) != 0 {
		t.Fatalf("previous chat unavailable: %+v %v", chats, err)
	}
}

// The owner can compare what an answer changed, once the browser made the change.
func TestEditsOfAnswers(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if in.Instruction == "Resize" {
			sendTool(w, "size", "resize_block", `{"expectedText":"two","width":300,"finalReply":"Smaller"}`)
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
	size := snapshot("size", "one two")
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
	if made := edits(); !reflect.DeepEqual(made, AnswerEdits{"comment-ai": edit, "page-ai": edit}) {
		t.Errorf("%+v", made)
	}
	// The messages of a comment are in its thread, not in the chat.
	if got := string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)); strings.Contains(got, "comment-ai") || !strings.Contains(got, "page-ai") {
		t.Error(got)
	}
	call(t, mux, "GET", "/api/files/none/chat/edits", nil, 404)
}
