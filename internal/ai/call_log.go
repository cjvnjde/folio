package ai

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const callLogSchema = `
CREATE TABLE IF NOT EXISTS ai_call_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 started INTEGER NOT NULL,
 finished INTEGER NOT NULL,
 duration_ms INTEGER NOT NULL,
 provider TEXT NOT NULL DEFAULT '',
 kind TEXT NOT NULL DEFAULT '',
 model TEXT NOT NULL DEFAULT '',
 request_id TEXT NOT NULL DEFAULT '',
 conversation_id TEXT NOT NULL DEFAULT '',
 document_id TEXT NOT NULL DEFAULT '',
 method TEXT NOT NULL,
 url TEXT NOT NULL,
 request_headers TEXT NOT NULL DEFAULT '{}',
 request_body TEXT NOT NULL DEFAULT '',
 request_bytes INTEGER NOT NULL DEFAULT 0,
 request_truncated INTEGER NOT NULL DEFAULT 0,
 status INTEGER NOT NULL DEFAULT 0,
 response_headers TEXT NOT NULL DEFAULT '{}',
 response_body TEXT NOT NULL DEFAULT '',
 response_bytes INTEGER NOT NULL DEFAULT 0,
 response_truncated INTEGER NOT NULL DEFAULT 0,
 error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ai_call_logs_started ON ai_call_logs(started DESC, id DESC);
CREATE INDEX IF NOT EXISTS ai_call_logs_request ON ai_call_logs(request_id) WHERE request_id<>'';
CREATE INDEX IF NOT EXISTS ai_call_logs_conv ON ai_call_logs(conversation_id) WHERE conversation_id<>'';`

const (
	// Maximum number of provider HTTP calls kept in ai_call_logs.
	maxLogEntries = 500
	// Maximum stored UTF-8 bytes per request or response body.
	maxLogBodyBytes = 4 << 20
	// Approximate total body bytes kept across all rows before pruning oldest entries.
	maxLogTotalBytes = 100 << 20
	// Default and maximum byte slice returned by ReadCallLog per body.
	defaultReadLogLimit = 64 << 10
	maxReadLogLimit     = 512 << 10
)

func openCallLogs(db *sql.DB) error {
	_, err := db.Exec(callLogSchema)
	return err
}

// CallLogFilter narrows ListCallLogs results.
type CallLogFilter struct {
	Limit          int
	BeforeID       int64
	RequestID      string
	ConversationID string
	Kind           string
	Provider       string
	Model          string
	Status         int
	ErrorsOnly     bool
	Search         string
}

// CallLogSummary is one logged provider HTTP call without its full bodies.
type CallLogSummary struct {
	ID                int64     `json:"id"`
	StartedAt         time.Time `json:"startedAt"`
	FinishedAt        time.Time `json:"finishedAt"`
	DurationMs        int64     `json:"durationMs"`
	Provider          string    `json:"provider,omitempty"`
	Kind              string    `json:"kind,omitempty"`
	Model             string    `json:"model,omitempty"`
	RequestID         string    `json:"requestId,omitempty"`
	ConversationID    string    `json:"conversationId,omitempty"`
	DocumentID        string    `json:"documentId,omitempty"`
	Method            string    `json:"method"`
	URL               string    `json:"url"`
	Status            int       `json:"status"`
	RequestBytes      int       `json:"requestBytes"`
	RequestTruncated  bool      `json:"requestTruncated,omitempty"`
	ResponseBytes     int       `json:"responseBytes"`
	ResponseTruncated bool      `json:"responseTruncated,omitempty"`
	Error             string    `json:"error,omitempty"`
}

// CallLogList is the result of ListCallLogs.
type CallLogList struct {
	Enabled      bool             `json:"enabled"`
	Logs         []CallLogSummary `json:"logs"`
	NextBeforeID int64            `json:"nextBeforeId,omitempty"`
}

// CallLogDetail is one logged provider HTTP call with headers and sliced bodies.
type CallLogDetail struct {
	CallLogSummary
	RequestHeaders        map[string]string `json:"requestHeaders,omitempty"`
	RequestBody           string            `json:"requestBody,omitempty"`
	RequestOffset         int               `json:"requestOffset,omitzero"`
	RequestReturnedBytes  int               `json:"requestReturnedBytes,omitzero"`
	RequestHasMore        bool              `json:"requestHasMore,omitempty"`
	ResponseHeaders       map[string]string `json:"responseHeaders,omitempty"`
	ResponseBody          string            `json:"responseBody,omitempty"`
	ResponseOffset        int               `json:"responseOffset,omitzero"`
	ResponseReturnedBytes int               `json:"responseReturnedBytes,omitzero"`
	ResponseHasMore       bool              `json:"responseHasMore,omitempty"`
}

type logMetaKey struct{}

// logMeta carries optional high-level call context through context.Context.
type logMeta struct {
	Kind           string
	Model          string
	RequestID      string
	ConversationID string
	DocumentID     string
}

func withLogMeta(ctx context.Context, meta logMeta) context.Context {
	if prev, ok := ctx.Value(logMetaKey{}).(logMeta); ok {
		meta.Kind = cmp.Or(meta.Kind, prev.Kind)
		meta.Model = cmp.Or(meta.Model, prev.Model)
		meta.RequestID = cmp.Or(meta.RequestID, prev.RequestID)
		meta.ConversationID = cmp.Or(meta.ConversationID, prev.ConversationID)
		meta.DocumentID = cmp.Or(meta.DocumentID, prev.DocumentID)
	}
	return context.WithValue(ctx, logMetaKey{}, meta)
}

func logMetaFrom(ctx context.Context) logMeta {
	if m, ok := ctx.Value(logMetaKey{}).(logMeta); ok {
		return m
	}
	return logMeta{}
}

type callLogger struct {
	db       *sql.DB
	on       atomic.Bool
	maxRows  int
	maxBytes int64
	mu       sync.Mutex // serializes pruning
}

func newCallLogger(db *sql.DB) *callLogger {
	return &callLogger{db: db, maxRows: maxLogEntries, maxBytes: maxLogTotalBytes}
}

func (l *callLogger) enabled() bool      { return l != nil && l.on.Load() }
func (l *callLogger) setEnabled(on bool) { l.on.Store(on) }

type callLogRecord struct {
	started           time.Time
	finished          time.Time
	provider          string
	kind              string
	model             string
	requestID         string
	conversationID    string
	documentID        string
	method            string
	url               string
	requestHeaders    string
	requestBody       string
	requestBytes      int
	requestTruncated  bool
	status            int
	responseHeaders   string
	responseBody      string
	responseBytes     int
	responseTruncated bool
	errText           string
}

func (l *callLogger) record(r callLogRecord) {
	if l == nil || l.db == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	dur := r.finished.Sub(r.started).Milliseconds()
	if dur < 0 {
		dur = 0
	}
	_, err := l.db.ExecContext(ctx, `INSERT INTO ai_call_logs(
		started, finished, duration_ms, provider, kind, model,
		request_id, conversation_id, document_id,
		method, url, request_headers, request_body, request_bytes, request_truncated,
		status, response_headers, response_body, response_bytes, response_truncated, error
	) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		r.started.UnixMilli(), r.finished.UnixMilli(), dur,
		r.provider, r.kind, r.model,
		r.requestID, r.conversationID, r.documentID,
		r.method, r.url, r.requestHeaders, r.requestBody, r.requestBytes, boolInt(r.requestTruncated),
		r.status, r.responseHeaders, r.responseBody, r.responseBytes, boolInt(r.responseTruncated), r.errText,
	)
	if err != nil {
		log.Printf("ai call log: %v", err)
		return
	}
	l.prune(ctx)
}

func (l *callLogger) prune(ctx context.Context) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.maxRows > 0 {
		_, _ = l.db.ExecContext(ctx, `DELETE FROM ai_call_logs WHERE id NOT IN (SELECT id FROM ai_call_logs ORDER BY id DESC LIMIT ?)`, l.maxRows)
	}
	if l.maxBytes > 0 {
		var total int64
		if err := l.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(LENGTH(request_body) + LENGTH(response_body)), 0) FROM ai_call_logs`).Scan(&total); err == nil && total > l.maxBytes {
			// Delete oldest entries until under cap (keeping at least the newest row).
			rows, err := l.db.QueryContext(ctx, `SELECT id, LENGTH(request_body) + LENGTH(response_body) FROM ai_call_logs ORDER BY id ASC`)
			if err == nil {
				var drop []int64
				for rows.Next() && total > l.maxBytes {
					var id int64
					var sz int64
					if rows.Scan(&id, &sz) == nil {
						drop = append(drop, id)
						total -= sz
					}
				}
				rows.Close()
				// Keep at least the latest entry if everything was huge.
				if len(drop) > 0 {
					var maxID int64
					_ = l.db.QueryRowContext(ctx, `SELECT COALESCE(MAX(id), 0) FROM ai_call_logs`).Scan(&maxID)
					for _, id := range drop {
						if id == maxID {
							continue
						}
						_, _ = l.db.ExecContext(ctx, `DELETE FROM ai_call_logs WHERE id=?`, id)
					}
				}
			}
		}
	}
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// loggingRoundTripper intercepts provider HTTP calls when the call logger is enabled.
type loggingRoundTripper struct {
	base     http.RoundTripper
	logger   *callLogger
	provider string
}

func (rt *loggingRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	base := rt.base
	if base == nil {
		base = http.DefaultTransport
	}
	if !rt.logger.enabled() {
		return base.RoundTrip(req)
	}

	started := time.Now()
	var reqRaw []byte
	if req.Body != nil {
		var err error
		reqRaw, err = io.ReadAll(req.Body)
		_ = req.Body.Close()
		if err != nil {
			return nil, err
		}
		req.Body = io.NopCloser(bytes.NewReader(reqRaw))
	}

	meta := logMetaFrom(req.Context())
	cleanURL := redactURL(req.URL)
	reqBody, reqTrunc := formatLogBody(reqRaw, req.Header.Get("Content-Type"), maxLogBodyBytes)
	model := cmp.Or(meta.Model, inferModel(reqRaw, req.URL))
	kind := cmp.Or(meta.Kind, inferKind(req.URL))
	reqHeaders := marshalRedactedHeaders(req.Header)

	res, err := base.RoundTrip(req)
	if err != nil {
		rt.logger.record(callLogRecord{
			started:          started,
			finished:         time.Now(),
			provider:         rt.provider,
			kind:             kind,
			model:            model,
			requestID:        meta.RequestID,
			conversationID:   meta.ConversationID,
			documentID:       meta.DocumentID,
			method:           req.Method,
			url:              cleanURL,
			requestHeaders:   reqHeaders,
			requestBody:      reqBody,
			requestBytes:     len(reqRaw),
			requestTruncated: reqTrunc,
			errText:          err.Error(),
		})
		return nil, err
	}

	rec := callLogRecord{
		started:          started,
		provider:         rt.provider,
		kind:             kind,
		model:            model,
		requestID:        meta.RequestID,
		conversationID:   meta.ConversationID,
		documentID:       meta.DocumentID,
		method:           req.Method,
		url:              cleanURL,
		requestHeaders:   reqHeaders,
		requestBody:      reqBody,
		requestBytes:     len(reqRaw),
		requestTruncated: reqTrunc,
		status:           res.StatusCode,
		responseHeaders:  marshalRedactedHeaders(res.Header),
	}
	res.Body = &teeLogBody{
		inner:       res.Body,
		logger:      rt.logger,
		rec:         rec,
		contentType: res.Header.Get("Content-Type"),
		capBytes:    maxLogBodyBytes,
	}
	return res, nil
}

type teeLogBody struct {
	inner       io.ReadCloser
	logger      *callLogger
	rec         callLogRecord
	contentType string
	capBytes    int

	mu        sync.Mutex
	buf       bytes.Buffer
	total     int
	truncated bool
	readErr   error
	once      sync.Once
}

func (b *teeLogBody) Read(p []byte) (int, error) {
	n, err := b.inner.Read(p)
	if n > 0 {
		b.mu.Lock()
		b.total += n
		if room := b.capBytes - b.buf.Len(); room > 0 {
			take := min(n, room)
			b.buf.Write(p[:take])
			if take < n {
				b.truncated = true
			}
		} else {
			b.truncated = true
		}
		b.mu.Unlock()
	}
	if err != nil && !errors.Is(err, io.EOF) {
		b.mu.Lock()
		b.readErr = err
		b.mu.Unlock()
	}
	return n, err
}

func (b *teeLogBody) Close() error {
	err := b.inner.Close()
	b.once.Do(func() {
		b.mu.Lock()
		raw := bytes.Clone(b.buf.Bytes())
		total := b.total
		truncated := b.truncated
		readErr := b.readErr
		b.mu.Unlock()

		body, binaryTrunc := formatLogBody(raw, b.contentType, b.capBytes)
		b.rec.finished = time.Now()
		b.rec.responseBody = body
		b.rec.responseBytes = total
		b.rec.responseTruncated = truncated || binaryTrunc
		if readErr != nil {
			b.rec.errText = readErr.Error()
		}
		b.logger.record(b.rec)
	})
	return err
}

func attachClientLogger(client *http.Client, logger *callLogger, providerName string) {
	if client == nil || logger == nil {
		return
	}
	if rt, ok := client.Transport.(*loggingRoundTripper); ok {
		rt.logger = logger
		rt.provider = providerName
		return
	}
	client.Transport = &loggingRoundTripper{
		base:     client.Transport,
		logger:   logger,
		provider: providerName,
	}
}

func (s *Service) attachProviderLogger(p provider, name string) {
	if s.callLog == nil || p == nil {
		return
	}
	switch v := p.(type) {
	case *openAI:
		attachClientLogger(v.client, s.callLog, name)
	case *anthropicProvider:
		attachClientLogger(v.client, s.callLog, name)
	case *geminiProvider:
		attachClientLogger(v.client, s.callLog, name)
	}
}

func redactHeaders(h http.Header) map[string]string {
	if len(h) == 0 {
		return map[string]string{}
	}
	out := make(map[string]string, len(h))
	for name, vals := range h {
		if isSensitiveHeader(name) {
			out[name] = "[REDACTED]"
		} else {
			out[name] = strings.Join(vals, ", ")
		}
	}
	return out
}

func marshalRedactedHeaders(h http.Header) string {
	raw, err := json.Marshal(redactHeaders(h), json.Deterministic(true))
	if err != nil {
		return "{}"
	}
	return string(raw)
}

func isSensitiveHeader(name string) bool {
	low := strings.ToLower(name)
	for _, token := range []string{"auth", "key", "token", "secret", "cookie", "credential"} {
		if strings.Contains(low, token) {
			return true
		}
	}
	return false
}

func redactURL(u *url.URL) string {
	if u == nil {
		return ""
	}
	cp := *u
	cp.User = nil
	if cp.RawQuery != "" {
		q := cp.Query()
		changed := false
		for k := range q {
			if isSensitiveHeader(k) {
				q.Set(k, "[REDACTED]")
				changed = true
			}
		}
		if changed {
			cp.RawQuery = q.Encode()
		}
	}
	return cp.String()
}

func formatLogBody(raw []byte, contentType string, capBytes int) (string, bool) {
	if len(raw) == 0 {
		return "", false
	}
	lowCT := strings.ToLower(contentType)
	if strings.HasPrefix(lowCT, "image/") || strings.HasPrefix(lowCT, "audio/") || strings.HasPrefix(lowCT, "video/") || strings.HasPrefix(lowCT, "application/octet-stream") {
		return fmt.Sprintf("[binary body: %d bytes, content-type: %s]", len(raw), contentType), false
	}
	truncated := false
	slice := raw
	if len(slice) > capBytes {
		slice = slice[:capBytes]
		// Back off any incomplete trailing UTF-8 rune.
		for len(slice) > 0 && !utf8.Valid(slice) && len(raw)-len(slice) < 4 {
			slice = slice[:len(slice)-1]
		}
		truncated = true
	}
	if !utf8.Valid(slice) {
		return fmt.Sprintf("[binary body: %d bytes, content-type: %s]", len(raw), cmp.Or(contentType, "unknown")), false
	}
	return string(slice), truncated
}

func inferModel(reqRaw []byte, u *url.URL) string {
	if len(reqRaw) > 0 && reqRaw[0] == '{' {
		var probe struct {
			Model string `json:"model"`
		}
		if json.Unmarshal(reqRaw, &probe) == nil && probe.Model != "" {
			return probe.Model
		}
	}
	if u != nil {
		// Gemini: /v1beta/models/<model>:streamGenerateContent
		if _, after, ok := strings.Cut(u.Path, "/models/"); ok && after != "" {
			if model, _, found := strings.Cut(after, ":"); found {
				return model
			}
		}
	}
	return ""
}

func inferKind(u *url.URL) string {
	if u == nil {
		return ""
	}
	p := strings.ToLower(u.Path)
	switch {
	case strings.Contains(p, "/chat/completions"), strings.Contains(p, "/v1/messages"), strings.Contains(p, "generatecontent"):
		return "chat"
	case strings.Contains(p, "/images"), strings.Contains(p, ":predict"):
		return "image"
	case strings.Contains(p, "/audio/"):
		return "voice"
	case strings.Contains(p, "/embeddings"), strings.Contains(p, "embedcontent"):
		return "embed"
	case strings.Contains(p, "/batches"), strings.Contains(p, "/files"):
		return "batch"
	case strings.HasSuffix(p, "/models"):
		return "models"
	default:
		return ""
	}
}

// CallLogsEnabled reports whether full AI provider call logging is currently enabled.
func (s *Service) CallLogsEnabled() bool { return s.callLog.enabled() }

// ListCallLogs returns logged AI provider calls, newest first.
func (s *Service) ListCallLogs(ctx context.Context, f CallLogFilter) (CallLogList, error) {
	limit := f.Limit
	if limit <= 0 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}
	var where []string
	var args []any
	if f.BeforeID > 0 {
		where = append(where, "id < ?")
		args = append(args, f.BeforeID)
	}
	if f.RequestID != "" {
		where = append(where, "request_id = ?")
		args = append(args, f.RequestID)
	}
	if f.ConversationID != "" {
		where = append(where, "conversation_id = ?")
		args = append(args, f.ConversationID)
	}
	if f.Kind != "" {
		where = append(where, "kind = ?")
		args = append(args, f.Kind)
	}
	if f.Provider != "" {
		where = append(where, "LOWER(provider) = LOWER(?)")
		args = append(args, f.Provider)
	}
	if f.Model != "" {
		where = append(where, "INSTR(LOWER(model), LOWER(?)) > 0")
		args = append(args, f.Model)
	}
	if f.Status > 0 {
		where = append(where, "status = ?")
		args = append(args, f.Status)
	}
	if f.ErrorsOnly {
		where = append(where, "(error <> '' OR status >= 400 OR status = 0)")
	}
	if f.Search != "" {
		where = append(where, "(INSTR(LOWER(request_body), LOWER(?)) > 0 OR INSTR(LOWER(response_body), LOWER(?)) > 0 OR INSTR(LOWER(url), LOWER(?)) > 0 OR INSTR(LOWER(error), LOWER(?)) > 0)")
		args = append(args, f.Search, f.Search, f.Search, f.Search)
	}
	query := `SELECT id, started, finished, duration_ms, provider, kind, model,
		request_id, conversation_id, document_id, method, url, status,
		request_bytes, request_truncated, response_bytes, response_truncated, error
		FROM ai_call_logs`
	if len(where) > 0 {
		query += " WHERE " + strings.Join(where, " AND ")
	}
	query += " ORDER BY id DESC LIMIT ?"
	args = append(args, limit+1)

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return CallLogList{}, err
	}
	defer rows.Close()

	out := CallLogList{Enabled: s.callLog.enabled(), Logs: []CallLogSummary{}}
	for rows.Next() {
		var item CallLogSummary
		var started, finished int64
		var reqTrunc, resTrunc int
		if err := rows.Scan(
			&item.ID, &started, &finished, &item.DurationMs,
			&item.Provider, &item.Kind, &item.Model,
			&item.RequestID, &item.ConversationID, &item.DocumentID,
			&item.Method, &item.URL, &item.Status,
			&item.RequestBytes, &reqTrunc, &item.ResponseBytes, &resTrunc, &item.Error,
		); err != nil {
			return CallLogList{}, err
		}
		item.StartedAt = time.UnixMilli(started).UTC()
		item.FinishedAt = time.UnixMilli(finished).UTC()
		item.RequestTruncated = reqTrunc != 0
		item.ResponseTruncated = resTrunc != 0
		out.Logs = append(out.Logs, item)
	}
	if err := rows.Err(); err != nil {
		return CallLogList{}, err
	}
	if len(out.Logs) > limit {
		out.Logs = out.Logs[:limit]
		out.NextBeforeID = out.Logs[len(out.Logs)-1].ID
	}
	return out, nil
}

// ReadCallLog returns one logged AI provider call with optional part and byte slicing.
func (s *Service) ReadCallLog(ctx context.Context, id int64, part string, offset, limit int) (CallLogDetail, bool, error) {
	if part == "" {
		part = "all"
	}
	if !slices.Contains([]string{"all", "request", "response"}, part) {
		return CallLogDetail{}, false, errors.New("part must be all, request or response")
	}
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = defaultReadLogLimit
	}
	if limit > maxReadLogLimit {
		limit = maxReadLogLimit
	}
	var item CallLogDetail
	var started, finished int64
	var reqTrunc, resTrunc int
	var reqHdrs, resHdrs, reqBody, resBody string
	err := s.db.QueryRowContext(ctx, `SELECT id, started, finished, duration_ms, provider, kind, model,
		request_id, conversation_id, document_id, method, url,
		request_headers, request_body, request_bytes, request_truncated,
		status, response_headers, response_body, response_bytes, response_truncated, error
		FROM ai_call_logs WHERE id = ?`, id).Scan(
		&item.ID, &started, &finished, &item.DurationMs,
		&item.Provider, &item.Kind, &item.Model,
		&item.RequestID, &item.ConversationID, &item.DocumentID,
		&item.Method, &item.URL,
		&reqHdrs, &reqBody, &item.RequestBytes, &reqTrunc,
		&item.Status, &resHdrs, &resBody, &item.ResponseBytes, &resTrunc, &item.Error,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return CallLogDetail{}, false, nil
	}
	if err != nil {
		return CallLogDetail{}, false, err
	}
	item.StartedAt = time.UnixMilli(started).UTC()
	item.FinishedAt = time.UnixMilli(finished).UTC()
	item.RequestTruncated = reqTrunc != 0
	item.ResponseTruncated = resTrunc != 0

	if part == "all" || part == "request" {
		_ = json.Unmarshal([]byte(reqHdrs), &item.RequestHeaders)
		item.RequestBody, item.RequestOffset, item.RequestReturnedBytes, item.RequestHasMore = sliceLogBody(reqBody, offset, limit)
	}
	if part == "all" || part == "response" {
		_ = json.Unmarshal([]byte(resHdrs), &item.ResponseHeaders)
		resOffset := 0
		if part == "response" {
			resOffset = offset
		}
		item.ResponseBody, item.ResponseOffset, item.ResponseReturnedBytes, item.ResponseHasMore = sliceLogBody(resBody, resOffset, limit)
	}
	return item, true, nil
}

func sliceLogBody(body string, offset, limit int) (chunk string, start, returned int, hasMore bool) {
	if len(body) == 0 || offset >= len(body) {
		return "", min(offset, len(body)), 0, false
	}
	// Advance offset to a valid UTF-8 rune boundary if needed.
	start = offset
	for start < len(body) && !utf8.RuneStart(body[start]) {
		start++
	}
	end := min(start+limit, len(body))
	for end > start && end < len(body) && !utf8.RuneStart(body[end]) {
		end--
	}
	chunk = body[start:end]
	return chunk, start, len(chunk), end < len(body)
}

// ClearCallLogs deletes all stored AI call logs.
func (s *Service) ClearCallLogs(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM ai_call_logs`)
	return err
}
