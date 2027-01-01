package bridge

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"folio/internal/ai"
)

type stubAILogs struct {
	enabled bool
	items   []ai.CallLogDetail
	chats   []ai.AIChatDetail
}

func (s *stubAILogs) ListCallLogs(_ context.Context, f ai.CallLogFilter) (ai.CallLogList, error) {
	var out []ai.CallLogSummary
	for _, item := range s.items {
		if f.Kind != "" && item.Kind != f.Kind {
			continue
		}
		out = append(out, item.CallLogSummary)
	}
	return ai.CallLogList{Enabled: s.enabled, Logs: out}, nil
}

func (s *stubAILogs) ReadCallLog(_ context.Context, id int64, part string, _, _ int) (ai.CallLogDetail, bool, error) {
	for _, item := range s.items {
		if item.ID == id {
			cp := item
			if part == "request" {
				cp.ResponseBody = ""
				cp.ResponseHeaders = nil
			} else if part == "response" {
				cp.RequestBody = ""
				cp.RequestHeaders = nil
			}
			return cp, true, nil
		}
	}
	return ai.CallLogDetail{}, false, nil
}

func (s *stubAILogs) ListAIChats(_ context.Context, f ai.AIChatFilter) (ai.AIChatList, error) {
	var out []ai.AIChatSummary
	for _, c := range s.chats {
		if f.DocumentID != "" && c.DocumentID != f.DocumentID {
			continue
		}
		cost := c.Cost
		out = append(out, ai.AIChatSummary{
			ID:         c.ID,
			Title:      c.Title,
			DocumentID: c.DocumentID,
			Path:       c.Path,
			Turns:      len(c.Turns),
			Cost:       &cost,
		})
	}
	return ai.AIChatList{Chats: out}, nil
}

func (s *stubAILogs) ReadAIChat(_ context.Context, id string, _, _ int, includeTranscript bool) (ai.AIChatDetail, bool, error) {
	for _, c := range s.chats {
		if c.ID == id {
			cp := c
			if !includeTranscript {
				cp.Turns = append([]ai.AIChatTurn(nil), c.Turns...)
				for i := range cp.Turns {
					cp.Turns[i].Transcript = nil
				}
			}
			return cp, true, nil
		}
	}
	return ai.AIChatDetail{}, false, nil
}

func TestLogsScopeRejectedWithFolder(t *testing.T) {
	raw := `[{"tokenSha256":"` + digest("tok") + `","scopes":["logs"],"folder":"Notes"}]`
	if _, err := parseGrants(raw); err == nil {
		t.Fatal("expected logs scope with folder to be rejected")
	}
	rawOK := `[{"tokenSha256":"` + digest("tok") + `","scopes":["logs"]}]`
	if _, err := parseGrants(rawOK); err != nil {
		t.Fatalf("expected root logs scope to be valid, got %v", err)
	}
}

func TestMCPAILogTools(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	logs := &stubAILogs{
		enabled: true,
		items: []ai.CallLogDetail{
			{
				CallLogSummary: ai.CallLogSummary{
					ID:           7,
					StartedAt:    now,
					FinishedAt:   now.Add(50 * time.Millisecond),
					DurationMs:   50,
					Provider:     "openrouter",
					Kind:         "chat",
					Model:        "test/model",
					Method:       "POST",
					URL:          "https://openrouter.ai/api/v1/chat/completions",
					Status:       200,
					RequestBytes: 42,
				},
				RequestHeaders:  map[string]string{"Authorization": "[REDACTED]"},
				RequestBody:     `{"model":"test/model"}`,
				ResponseHeaders: map[string]string{"Content-Type": "text/event-stream"},
				ResponseBody:    `data: {"ok":true}`,
			},
		},
		chats: []ai.AIChatDetail{
			{
				ID:         "conv-1",
				Title:      "Watership Down",
				DocumentID: "doc-1",
				Path:       "Books/Watership Down.md",
				TotalTurns: 1,
				Cost:       ai.ChatCost{Cost: 0.42, Exact: true},
				Turns: []ai.AIChatTurn{
					{
						Seq:        1,
						RequestID:  "req-1",
						Prompt:     "Define tharn",
						Reply:      "Frozen with fear.",
						Transcript: json.RawMessage(`[{"role":"user","content":"Define tharn"}]`),
					},
				},
			},
		},
	}

	grants, _ := json.Marshal([]grant{
		{TokenSHA256: digest("read-only"), Scopes: []string{scopeRead}},
		{TokenSHA256: digest("dbg"), Scopes: []string{scopeLogs}},
	})
	w := newWorkspace(t, func(c *Config) {
		c.Grants = string(grants)
		c.AILogs = logs
	})

	// 1. Grant without logs scope is denied.
	noLogs := w.client(t, "read-only")
	call(t, noLogs, "list_ai_logs", fields{}, "insufficient_scope")
	call(t, noLogs, "list_ai_chats", fields{}, "insufficient_scope")
	call(t, noLogs, "read_ai_chat", fields{"id": "conv-1"}, "insufficient_scope")

	// 2. Grant with logs scope can list and read logs and chats.
	withLogs := w.client(t, "dbg")
	listed := call(t, withLogs, "list_ai_logs", fields{"kind": "chat"}, "")
	if listed["enabled"] != true {
		t.Fatalf("expected enabled=true, got %v", listed["enabled"])
	}
	rows, _ := listed["logs"].([]any)
	if len(rows) != 1 {
		t.Fatalf("expected 1 log entry, got %v", listed["logs"])
	}

	detail := call(t, withLogs, "read_ai_log", fields{"id": 7, "part": "request"}, "")
	entry, _ := detail["log"].(map[string]any)
	if entry["requestBody"] != `{"model":"test/model"}` {
		t.Fatalf("unexpected requestBody: %v", entry["requestBody"])
	}
	if _, hasResp := entry["responseBody"]; hasResp {
		t.Fatalf("expected responseBody omitted when part=request, got %v", entry["responseBody"])
	}

	call(t, withLogs, "read_ai_log", fields{"id": 999}, "not_found")

	chatList := call(t, withLogs, "list_ai_chats", fields{}, "")
	chatRows, _ := chatList["chats"].([]any)
	if len(chatRows) != 1 {
		t.Fatalf("expected 1 chat, got %v", chatList["chats"])
	}

	chatDetail := call(t, withLogs, "read_ai_chat", fields{"id": "conv-1"}, "")
	chatObj, _ := chatDetail["chat"].(map[string]any)
	turns, _ := chatObj["turns"].([]any)
	if len(turns) != 1 {
		t.Fatalf("expected 1 turn, got %v", chatObj["turns"])
	}
	firstTurn, _ := turns[0].(map[string]any)
	if _, hasTranscript := firstTurn["transcript"]; hasTranscript {
		t.Fatalf("expected transcript omitted by default, got %v", firstTurn["transcript"])
	}

	withTranscript := call(t, withLogs, "read_ai_chat", fields{"id": "conv-1", "includeTranscript": true}, "")
	chatObj2, _ := withTranscript["chat"].(map[string]any)
	turns2, _ := chatObj2["turns"].([]any)
	firstTurn2, _ := turns2[0].(map[string]any)
	if _, hasTranscript := firstTurn2["transcript"]; !hasTranscript {
		t.Fatalf("expected transcript when includeTranscript=true, got %v", firstTurn2)
	}

	call(t, withLogs, "read_ai_chat", fields{"id": "missing"}, "not_found")
}
