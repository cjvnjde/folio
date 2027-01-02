package ai

import (
	"bytes"
	"encoding/json/v2"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestCallLoggingDisabledByDefaultAndCapturesWhenEnabled(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/chat/completions":
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Set-Cookie", "session=secret-cookie")
			w.Header().Set("X-Request-Id", "req-upstream-1")
			_, _ = io.WriteString(w, "data: {\"id\":\"cmpl-1\",\"choices\":[{\"delta\":{\"content\":\"Hello\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: {\"id\":\"cmpl-1\",\"choices\":[{\"delta\":{\"content\":\" world\"},\"finish_reason\":\"stop\"}]}\n\n")
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
		case "/v1/error":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"error":{"message":"rate limited"}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	svc, err := New(Settings{BaseURL: srv.URL + "/v1", Key: "sk-super-secret-key", MaxCalls: 10, MaxOutput: 1 << 20}, store)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(svc.Close)

	// 1. Disabled by default: calls are not logged.
	if svc.CallLogsEnabled() {
		t.Fatal("expected call logging to be disabled by default")
	}
	oa := svc.provider.(*bifrostProvider)
	res, err := oa.postDirect(t.Context(), "/chat/completions", "text/event-stream", map[string]any{"model": "gpt-test", "messages": []any{}})
	if err != nil {
		t.Fatalf("post failed: %v", err)
	}
	_, _ = io.ReadAll(res.Body)
	_ = res.Body.Close()

	list, err := svc.ListCallLogs(t.Context(), CallLogFilter{})
	if err != nil {
		t.Fatalf("ListCallLogs failed: %v", err)
	}
	if list.Enabled || len(list.Logs) != 0 {
		t.Fatalf("expected 0 logs when disabled, got enabled=%v len=%d", list.Enabled, len(list.Logs))
	}

	// 2. Enable via PUT /api/ai/personal.
	mux := http.NewServeMux()
	svc.Register(mux)
	req := httptest.NewRequest(http.MethodPut, "/api/ai/personal", strings.NewReader(`{"logCalls":true}`))
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/ai/personal status = %d: %s", rec.Code, rec.Body.String())
	}
	var personal Personal
	if err := json.Unmarshal(rec.Body.Bytes(), &personal); err != nil {
		t.Fatalf("unmarshal personal: %v", err)
	}
	if !personal.LogCalls || !svc.CallLogsEnabled() {
		t.Fatal("expected LogCalls to be enabled")
	}

	// 3. Streaming request with metadata is captured with secrets redacted.
	ctx := withLogMeta(t.Context(), logMeta{
		Kind:           "chat",
		RequestID:      "run-42",
		ConversationID: "conv-7",
		DocumentID:     "doc-1",
	})
	res, err = oa.postDirect(ctx, "/chat/completions", "text/event-stream", map[string]any{
		"model":    "gpt-test",
		"messages": []map[string]string{{"role": "user", "content": "Say hi"}},
	})
	if err != nil {
		t.Fatalf("post failed: %v", err)
	}
	_, _ = io.ReadAll(res.Body)
	_ = res.Body.Close()

	// 4. Error response (429) is also captured.
	_, err = oa.postDirect(ctx, "/error", "application/json", map[string]any{"model": "gpt-err"})
	if err == nil {
		t.Fatal("expected error for 429 response")
	}

	list, err = svc.ListCallLogs(t.Context(), CallLogFilter{})
	if err != nil {
		t.Fatalf("ListCallLogs failed: %v", err)
	}
	if !list.Enabled || len(list.Logs) != 2 {
		t.Fatalf("expected 2 logs, got enabled=%v len=%d", list.Enabled, len(list.Logs))
	}
	// Newest first: 429 error, then 200 stream.
	errLog := list.Logs[0]
	okLog := list.Logs[1]
	if errLog.Status != http.StatusTooManyRequests || errLog.Model != "gpt-err" {
		t.Fatalf("unexpected error log summary: %+v", errLog)
	}
	if okLog.Status != http.StatusOK || okLog.Model != "gpt-test" || okLog.RequestID != "run-42" || okLog.ConversationID != "conv-7" || okLog.Kind != "chat" {
		t.Fatalf("unexpected ok log summary: %+v", okLog)
	}

	// Verify filters: errorsOnly, requestId, search.
	onlyErr, err := svc.ListCallLogs(t.Context(), CallLogFilter{ErrorsOnly: true})
	if err != nil || len(onlyErr.Logs) != 1 || onlyErr.Logs[0].ID != errLog.ID {
		t.Fatalf("errorsOnly filter failed: %+v err=%v", onlyErr, err)
	}
	bySearch, err := svc.ListCallLogs(t.Context(), CallLogFilter{Search: "rate limited"})
	if err != nil || len(bySearch.Logs) != 1 || bySearch.Logs[0].ID != errLog.ID {
		t.Fatalf("search filter failed: %+v err=%v", bySearch, err)
	}

	// 5. Read detail: verify redaction and full SSE body + slicing.
	detail, found, err := svc.ReadCallLog(t.Context(), okLog.ID, "all", 0, 0)
	if err != nil || !found {
		t.Fatalf("ReadCallLog failed: found=%v err=%v", found, err)
	}
	if detail.RequestHeaders["Authorization"] != "[REDACTED]" {
		t.Fatalf("expected Authorization to be redacted, got %q", detail.RequestHeaders["Authorization"])
	}
	if detail.ResponseHeaders["Set-Cookie"] != "[REDACTED]" {
		t.Fatalf("expected Set-Cookie to be redacted, got %q", detail.ResponseHeaders["Set-Cookie"])
	}
	if detail.ResponseHeaders["X-Request-Id"] != "req-upstream-1" {
		t.Fatalf("expected non-secret header preserved, got %q", detail.ResponseHeaders["X-Request-Id"])
	}
	if strings.Contains(detail.RequestBody, "sk-super-secret-key") || !strings.Contains(detail.RequestBody, "Say hi") {
		t.Fatalf("unexpected requestBody: %s", detail.RequestBody)
	}
	if !strings.Contains(detail.ResponseBody, "Hello") || !strings.Contains(detail.ResponseBody, "[DONE]") {
		t.Fatalf("unexpected responseBody: %s", detail.ResponseBody)
	}

	// Slicing response part.
	part, found, err := svc.ReadCallLog(t.Context(), okLog.ID, "response", 6, 12)
	if err != nil || !found {
		t.Fatalf("ReadCallLog slice failed: found=%v err=%v", found, err)
	}
	if part.RequestBody != "" || len(part.ResponseBody) != 12 || !part.ResponseHasMore || part.ResponseOffset != 6 {
		t.Fatalf("unexpected sliced response: offset=%d len=%d hasMore=%v reqLen=%d", part.ResponseOffset, len(part.ResponseBody), part.ResponseHasMore, len(part.RequestBody))
	}

	// 6. Retention pruning.
	svc.callLog.maxRows = 2
	_, _ = oa.postDirect(ctx, "/error", "application/json", map[string]any{"model": "gpt-3"})
	list, err = svc.ListCallLogs(t.Context(), CallLogFilter{})
	if err != nil || len(list.Logs) != 2 {
		t.Fatalf("expected retention cap of 2, got len=%d err=%v", len(list.Logs), err)
	}
	if list.Logs[0].Model != "gpt-3" {
		t.Fatalf("expected newest entry to be gpt-3, got %q", list.Logs[0].Model)
	}
}

func TestFormatLogBodyHandlesBinaryAndTruncation(t *testing.T) {
	body, trunc := formatLogBody([]byte{0xff, 0xfe, 0x00, 0x01}, "audio/mpeg", 1024)
	if trunc || !strings.Contains(body, "[binary body: 4 bytes") {
		t.Fatalf("unexpected binary formatting: %q trunc=%v", body, trunc)
	}
	long := bytes.Repeat([]byte("a"), 100)
	body, trunc = formatLogBody(long, "application/json", 25)
	if !trunc || len(body) != 25 {
		t.Fatalf("expected truncation to 25 bytes, got len=%d trunc=%v", len(body), trunc)
	}
}
