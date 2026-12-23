package ai

import "testing"

func TestPassageHistoryUpgrade(t *testing.T) {
	s, _, _ := fixture(t, nil)
	// Reproduce a database from before numbered references.
	if _, err := s.db.Exec(`ALTER TABLE ai_turns DROP COLUMN passages;
 INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished)
 VALUES ('old','main','chat','question','reply',1,2)`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := ensurePassages(s.db); err != nil {
			t.Fatal(err)
		}
	}
	chats, err := s.conversations(t.Context(), "main", -1, 0)
	if err != nil || len(chats) != 1 || len(chats[0].Messages) != 2 || chats[0].Messages[0].Text != "question" || len(chats[0].Messages[0].Passages) != 0 {
		t.Fatalf("previous chat unavailable: %+v %v", chats, err)
	}
}
