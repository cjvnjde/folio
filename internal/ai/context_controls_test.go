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

func TestContextUsageReportedAndPersisted(t *testing.T) {
	step := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		step++
		if step == 1 {
			fmt.Fprint(w, `data: {"choices":[],"usage":{"prompt_tokens":12000,"completion_tokens":100}}`+"\n\n")
			sendTool(w, "1", "list_tags", `{}`)
			return
		}
		// Second step of the same run has higher prompt_tokens: contextUsed should reflect
		// this final call's Read+Written (18_000 + 500 = 18_500), not the sum across steps.
		fmt.Fprint(w, `data: {"choices":[],"usage":{"prompt_tokens":18000,"completion_tokens":500,"prompt_tokens_details":{"cached_tokens":11000}}}`+"\n\n")
		sendChunks(w, "Done.")
	})
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 200_000}})

	q := snapshot("ctx-1", "one two")
	q.ConversationID = "chat-ctx"
	_, final := runEvents(t, mux, q)
	if final.Error != "" {
		t.Fatalf("unexpected error: %s", final.Error)
	}
	wantUsed, wantLimit := 18_500, room(200_000)
	if final.ContextUsed != wantUsed || final.ContextLimit != wantLimit {
		t.Fatalf("RunEvent context = (%d, %d), want (%d, %d)", final.ContextUsed, final.ContextLimit, wantUsed, wantLimit)
	}

	var chats []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats); err != nil || len(chats) != 1 {
		t.Fatalf("get chat: %v %+v", err, chats)
	}
	aiMsg := chats[0].Messages[len(chats[0].Messages)-1]
	if aiMsg.ContextUsed != wantUsed || aiMsg.ContextLimit != wantLimit {
		t.Fatalf("persisted ChatMessage context = (%d, %d), want (%d, %d)", aiMsg.ContextUsed, aiMsg.ContextLimit, wantUsed, wantLimit)
	}
}

func TestManualCompactEndpoint(t *testing.T) {
	type sentRequest struct {
		Messages []jsontext.Value `json:"messages"`
		Tools    jsontext.Value   `json:"tools"`
	}
	var requests []sentRequest
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var in sentRequest
		if err := json.UnmarshalRead(r.Body, &in); err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(in.Messages) > 0 && strings.Contains(string(in.Messages[0]), "Name a chat by its topic.") {
			sendChunks(w, "Title")
			return
		}
		requests = append(requests, in)
		last := string(in.Messages[len(in.Messages)-1])
		if strings.Contains(last, "This comes from Folio") {
			if !strings.Contains(last, "Keep the citations table") {
				t.Errorf("manual compact did not include owner focus: %s", last)
			}
			fmt.Fprint(w, `data: {"choices":[],"usage":{"prompt_tokens":46000,"completion_tokens":300,"cost":0.12}}`+"\n\n")
			sendChunks(w, "## Goal\nCitations table kept.")
			return
		}
		fmt.Fprint(w, `data: {"choices":[],"usage":{"prompt_tokens":45000,"completion_tokens":200,"cost":0.10}}`+"\n\n")
		sendChunks(w, "answer")
	})
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 200_000}})
	// Both add instructions and tools to a turn, so a summary needs them for the cache too.
	withSandbox(t, s, func(fakeSandboxReq) (int, map[string]any) { return 500, nil })
	withTracker(t, s)
	// Compact must NOT be killed by the short requestTimeout (3 minutes in prod).
	s.requestTimeout = 5 * time.Millisecond

	q := snapshot("turn-1", "one two")
	q.ConversationID, q.Prompt, q.Servers = "chat-manual", "First question for @Tracker", []string{"Tracker"}
	runEvents(t, mux, q)
	q.ID, q.Prompt = "turn-2", "Second question"
	runEvents(t, mux, q)

	if len(requests) != 2 {
		t.Fatalf("expected 2 requests before compact, got %d", len(requests))
	}

	raw := call(t, mux, "POST", "/api/ai/chats/chat-manual/compact", CompactChatRequest{
		Focus: "Keep the citations table",
		After: "turn-2-ai",
	}, 200)
	var got Compacted
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if got.MessageID != "turn-2-ai" || got.Summary != "## Goal\nCitations table kept." {
		t.Fatalf("unexpected compacted payload: %+v", got)
	}
	if got.ContextUsed <= 0 || got.ContextLimit != room(200_000) {
		t.Fatalf("unexpected compacted context counts: %+v", got)
	}
	// Compaction cost (0.12) must be merged into turn-2's cost (0.10 -> 0.22) and total soFar (0.32).
	if len(got.Cost) != 1 || got.Cost[0].Calls != 2 || got.Cost[0].Cost == nil || *got.Cost[0].Cost < 0.219 || *got.Cost[0].Cost > 0.221 {
		t.Fatalf("compaction cost not merged into Compacted.Cost: %+v", got.Cost)
	}
	if got.SoFar == nil || got.SoFar.Cost < 0.319 || got.SoFar.Cost > 0.321 {
		t.Fatalf("compaction cost not included in Compacted.SoFar: %+v", got.SoFar)
	}

	// Verify warm prefix match for prompt caching.
	before, sum := requests[1], requests[2]
	n := len(before.Messages)
	if len(sum.Messages) != n+2 || !bytes.Equal(before.Tools, sum.Tools) ||
		!slices.EqualFunc(before.Messages, sum.Messages[:n], func(a, b jsontext.Value) bool { return bytes.Equal(a, b) }) {
		t.Errorf("manual compact did not preserve warm cache prefix")
	}

	// Persisted summary, updated contextUsed, and merged cost are reflected in history.
	msgs := messagesOf(t, mux)
	last := msgs[len(msgs)-1]
	if last.Summary != got.Summary || last.ContextUsed != got.ContextUsed {
		t.Fatalf("history not updated: %+v", last)
	}
	if len(last.Cost) != 1 || last.Cost[0].Calls != 2 || last.Cost[0].Cost == nil || *last.Cost[0].Cost < 0.219 {
		t.Fatalf("persisted turn cost did not include compaction: %+v", last.Cost)
	}
	if last.SoFar == nil || last.SoFar.Cost < 0.319 {
		t.Fatalf("persisted soFar did not include compaction: %+v", last.SoFar)
	}

	// Compacting again with no new turns is rejected cleanly.
	call(t, mux, "POST", "/api/ai/chats/chat-manual/compact", CompactChatRequest{}, 409)
	// Invalid focus and unknown chat return 400 / 404.
	call(t, mux, "POST", "/api/ai/chats/chat-manual/compact", CompactChatRequest{Focus: strings.Repeat("a", maxFocusChars+1)}, 400)
	call(t, mux, "POST", "/api/ai/chats/missing-chat/compact", CompactChatRequest{}, 404)
}

func TestChatHandoffEndpoint(t *testing.T) {
	wantFocus := "Focus on methodology"
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if strings.Contains(in.Instruction, "fresh chat with a clean context window") {
			if wantFocus != "" && !strings.Contains(in.Instruction, wantFocus) {
				t.Errorf("handoff missing focus %q: %s", wantFocus, in.Instruction)
			}
			sendChunks(w, "## Goal\nContinue methodology analysis.\n\n## Referenced Notes & Files\n- Main.md")
			return
		}
		fmt.Fprint(w, `data: {"choices":[],"usage":{"prompt_tokens":30000,"completion_tokens":200}}`+"\n\n")
		sendChunks(w, "Noted.")
	})
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 200_000}})

	// 1. Note chat handoff
	q := snapshot("h1", "one two")
	q.ConversationID, q.Prompt = "orig-note-chat", "Analyze methodology"
	runEvents(t, mux, q)

	raw := call(t, mux, "POST", "/api/ai/chats/orig-note-chat/handoff", HandoffChatRequest{
		Focus: "Focus on methodology",
	}, 200)
	var res HandoffChatResult
	if err := json.Unmarshal(raw, &res); err != nil {
		t.Fatal(err)
	}
	if res.DocumentID != "main" || res.Folder || res.Conversation.ID == "" || res.Conversation.ID == "orig-note-chat" {
		t.Fatalf("unexpected handoff metadata: %+v", res)
	}
	if len(res.Conversation.Messages) != 2 {
		t.Fatalf("expected 2 seed messages, got %+v", res.Conversation.Messages)
	}
	seedUser, seedAI := res.Conversation.Messages[0], res.Conversation.Messages[1]
	if !strings.Contains(seedUser.Text, "(/n/main#chat-orig-note-chat)") || !strings.Contains(seedUser.Text, "Focus on methodology") {
		t.Errorf("unexpected seed prompt: %q", seedUser.Text)
	}
	if !strings.Contains(seedAI.Text, "Continue methodology analysis.") || seedAI.ContextUsed <= 0 || seedAI.ContextLimit != room(200_000) {
		t.Errorf("unexpected seed answer: %+v", seedAI)
	}

	// Original chat must remain intact alongside the new handoff chat.
	var chats []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats); err != nil {
		t.Fatal(err)
	}
	if len(chats) != 2 {
		t.Fatalf("expected 2 conversations (handoff + original), got %d", len(chats))
	}
	origIdx := slices.IndexFunc(chats, func(c Conversation) bool { return c.ID == "orig-note-chat" })
	if origIdx < 0 || len(chats[origIdx].Messages) != 2 || chats[origIdx].Messages[1].Summary != "" {
		t.Fatalf("original chat was modified: %+v", chats)
	}

	// 2. Standalone chat handoff
	wantFocus = ""
	ownReq := inOwnChat("own-1", "orig-own-chat", "Research topic")
	runEvents(t, mux, ownReq)
	ownRaw := call(t, mux, "POST", "/api/ai/chats/orig-own-chat/handoff", HandoffChatRequest{}, 200)
	var ownRes HandoffChatResult
	if err := json.Unmarshal(ownRaw, &ownRes); err != nil {
		t.Fatal(err)
	}
	if ownRes.DocumentID != "" || !strings.Contains(ownRes.Conversation.Messages[0].Text, "(/chat/orig-own-chat)") {
		t.Fatalf("unexpected standalone handoff: %+v", ownRes)
	}
}

func TestConfigIncludesEnabledModelWindows(t *testing.T) {
	s, _, _ := fixture(t, nil)
	s.keepCatalog([]AvailableModel{
		{ID: "synthetic-model", Window: 200_000},
		{ID: "other-model", Window: 1_000_000},
		{ID: "not-enabled", Window: 64_000},
	})
	cfg := s.Config()
	want := ModelWindow{Size: 200_000, Room: room(200_000)}
	if cfg.Windows["synthetic-model"] != want || cfg.Windows["other-model"].Room != room(1_000_000) {
		t.Fatalf("unexpected config windows: %+v", cfg.Windows)
	}
	if _, leaked := cfg.Windows["not-enabled"]; leaked {
		t.Errorf("included disabled model window: %+v", cfg.Windows)
	}
}

func TestSummariesTellWhyTheProviderRefused(t *testing.T) {
	paid := true
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if !paid {
			w.WriteHeader(http.StatusPaymentRequired)
			return
		}
		sendChunks(w, "Noted.")
	})
	q := snapshot("p1", "one two")
	q.ConversationID = "unpaid-chat"
	runEvents(t, mux, q)
	paid = false
	for _, action := range []string{"compact", "handoff"} {
		if raw := call(t, mux, "POST", "/api/ai/chats/unpaid-chat/"+action, struct{}{}, 502); !strings.Contains(string(raw), "HTTP 402") {
			t.Errorf("%s doesn't say why: %s", action, raw)
		}
	}
}
