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

	// 2. Grant with logs scope can list and read.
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
}
