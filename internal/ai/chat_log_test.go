package ai

import (
	"testing"
	"time"

	"folio/internal/vault"
)

func TestListAndReadAIChats(t *testing.T) {
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	if _, err := store.Apply(vault.Operation{
		Kind:           "create",
		OpID:           "create-book",
		EntityID:       "doc-book",
		Path:           "Books/Watership Down.md",
		DeviceID:       "test",
		DeviceSequence: 1,
	}); err != nil {
		t.Fatal(err)
	}

	svc, err := New(Settings{BaseURL: "http://127.0.0.1:1/v1", Key: "sk-test", MaxCalls: 10, MaxOutput: 1 << 20}, store)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(svc.Close)

	now := time.Now().UTC().Truncate(time.Millisecond)
	insert := `INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished,transcript,topics,activity,cost,context_used,context_limit) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
	if _, err := svc.db.Exec(insert,
		"req-1", "doc-book", "conv-book", "Define tharn", "Frozen with fear.",
		now.Add(-2*time.Minute).UnixMilli(), now.Add(-1*time.Minute).UnixMilli(),
		`[{"role":"user","content":"Define tharn"}]`,
		`["research"]`,
		`[{"kind":"read","text":"Read","path":"Books/Watership Down.md"}]`,
		`[{"role":"default","model":"test/m","calls":2,"read":10000,"cached":2000,"written":500,"cost":0.15,"exact":true}]`,
		10500, 128000,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.db.Exec(insert,
		"req-2", "doc-book", "conv-book", "Define bracken", "A large fern.",
		now.Add(-30*time.Second).UnixMilli(), now.UnixMilli(),
		`[{"role":"user","content":"Define bracken"}]`,
		`["research"]`,
		`[]`,
		`[{"role":"default","model":"test/m","calls":1,"read":12000,"cached":9000,"written":300,"cost":0.10,"exact":true}]`,
		12300, 128000,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.db.Exec(insert,
		"req-3", "", "conv-own", "General question", "General answer.",
		now.Add(-5*time.Minute).UnixMilli(), now.Add(-4*time.Minute).UnixMilli(),
		`[]`, `[]`, `[]`, `[]`, 0, 0,
	); err != nil {
		t.Fatal(err)
	}

	// List all chats.
	all, err := svc.ListAIChats(t.Context(), AIChatFilter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(all.Chats) != 2 {
		t.Fatalf("expected 2 chats, got %d", len(all.Chats))
	}
	if all.Chats[0].ID != "conv-book" || all.Chats[0].Path != "Books/Watership Down.md" || all.Chats[0].Turns != 2 {
		t.Fatalf("unexpected first chat: %+v", all.Chats[0])
	}
	if all.Chats[0].Cost == nil || all.Chats[0].Cost.Cost < 0.249 || all.Chats[0].Cost.Cost > 0.251 {
		t.Fatalf("expected summed cost ~0.25, got %+v", all.Chats[0].Cost)
	}

	// Filter by search and documentId.
	bySearch, err := svc.ListAIChats(t.Context(), AIChatFilter{Search: "watership"})
	if err != nil {
		t.Fatal(err)
	}
	if len(bySearch.Chats) != 1 || bySearch.Chats[0].ID != "conv-book" {
		t.Fatalf("expected conv-book from search, got %+v", bySearch.Chats)
	}

	byDoc, err := svc.ListAIChats(t.Context(), AIChatFilter{DocumentID: "doc-book"})
	if err != nil {
		t.Fatal(err)
	}
	if len(byDoc.Chats) != 1 || byDoc.Chats[0].ID != "conv-book" {
		t.Fatalf("expected conv-book from documentId, got %+v", byDoc.Chats)
	}

	// Read with pagination and without transcript.
	page1, ok, err := svc.ReadAIChat(t.Context(), "conv-book", 0, 1, false)
	if err != nil || !ok {
		t.Fatalf("ReadAIChat page 1 failed: ok=%v err=%v", ok, err)
	}
	if page1.TotalTurns != 2 || len(page1.Turns) != 1 || page1.NextOffset != 1 {
		t.Fatalf("unexpected page 1: total=%d len=%d next=%d", page1.TotalTurns, len(page1.Turns), page1.NextOffset)
	}
	if len(page1.Turns[0].Transcript) != 0 {
		t.Fatalf("expected empty transcript when includeTranscript=false, got %s", string(page1.Turns[0].Transcript))
	}
	if page1.Cost.Cost < 0.249 || page1.Cost.Cost > 0.251 {
		t.Fatalf("expected full chat cost ~0.25 even on page 1, got %+v", page1.Cost)
	}

	// Read with transcript.
	page2, ok, err := svc.ReadAIChat(t.Context(), "conv-book", 1, 10, true)
	if err != nil || !ok {
		t.Fatalf("ReadAIChat page 2 failed: ok=%v err=%v", ok, err)
	}
	if len(page2.Turns) != 1 || page2.NextOffset != 0 {
		t.Fatalf("unexpected page 2: len=%d next=%d", len(page2.Turns), page2.NextOffset)
	}
	if string(page2.Turns[0].Transcript) != `[{"role":"user","content":"Define bracken"}]` {
		t.Fatalf("unexpected transcript: %s", string(page2.Turns[0].Transcript))
	}

	// Not found.
	if _, ok, err := svc.ReadAIChat(t.Context(), "missing", 0, 10, false); err != nil || ok {
		t.Fatalf("expected not found for missing chat, got ok=%v err=%v", ok, err)
	}
}
