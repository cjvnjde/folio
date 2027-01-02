package ai

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/maximhq/bifrost/core/providers/gemini"
)

const bridgeHeaderID = "X-Folio-Bridge-ID"

// bifrostBridge is an in-process loopback HTTP bridge that sits between Bifrost's
// fasthttp clients and upstream AI endpoints. Every Bifrost request passes through
// Folio's hardened net/http client (secrets.SafeDialer / LOCAL_HOSTS, no redirects,
// no env proxies, loggingRoundTripper) and canonical JSON marshaling.
type bifrostBridge struct {
	server  *http.Server
	ln      net.Listener
	secret  string
	baseURL string // http://127.0.0.1:<port>/<secret>

	mu    sync.RWMutex
	slots map[string]*bridgeSlot
	calls map[string]*bridgeCall
	seq   atomic.Uint64
}

type bridgeSlot struct {
	id       string
	protocol ProviderProtocol
	endpoint string
	provider *bifrostProvider
}

type bridgeCall struct {
	meta               logMeta
	maxBytes           int64
	stripStreamOptions bool
	ensureInputArray   bool
	openaiDetails      map[int][]reasoningDetail
	stripToolIndex     bool
	audioContentType   string
	extraQuery         map[string]string
	countWait          time.Duration
	captureBody        bool
	onActivity         func()

	mu              sync.Mutex
	status          int
	retryAfter      time.Duration
	errorBody       []byte
	rawBody         []byte
	hasReqBody      bool
	budgetExceeded  bool
	transportErr    error
	streamErr       error
	geminiUsage     used
	geminiBlocked   bool
	geminiMalformed bool
	geminiFinished  bool
	geminiCut       bool
	geminiSawAnswer bool
	sawDone         bool
	sawFinish       bool
	sawMessageStop  bool
	openaiReasoning reasoning
}

func newBifrostBridge() (*bifrostBridge, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	var tok [16]byte
	_, _ = rand.Read(tok[:])
	secret := hex.EncodeToString(tok[:])

	b := &bifrostBridge{
		ln:      ln,
		secret:  secret,
		baseURL: "http://" + ln.Addr().String() + "/" + secret,
		slots:   make(map[string]*bridgeSlot),
		calls:   make(map[string]*bridgeCall),
	}
	b.server = &http.Server{Handler: b}
	go func() {
		_ = b.server.Serve(ln)
	}()
	return b, nil
}

func (b *bifrostBridge) Close() {
	if b == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = b.server.Shutdown(ctx)
	_ = b.ln.Close()
}

func (b *bifrostBridge) slotURL(id string) string {
	return b.baseURL + "/" + id
}

func (b *bifrostBridge) registerSlot(slot *bridgeSlot) {
	b.mu.Lock()
	b.slots[slot.id] = slot
	b.mu.Unlock()
}

func (b *bifrostBridge) removeSlot(id string) {
	b.mu.Lock()
	delete(b.slots, id)
	b.mu.Unlock()
}

func (b *bifrostBridge) beginCall(c *bridgeCall) (string, func()) {
	id := strconv.FormatUint(b.seq.Add(1), 36)
	b.mu.Lock()
	b.calls[id] = c
	b.mu.Unlock()
	return id, func() {
		b.mu.Lock()
		delete(b.calls, id)
		b.mu.Unlock()
	}
}

func (b *bifrostBridge) lookupCall(id string) *bridgeCall {
	if id == "" {
		return nil
	}
	b.mu.RLock()
	c := b.calls[id]
	b.mu.RUnlock()
	return c
}

func (b *bifrostBridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rest, ok := strings.CutPrefix(r.URL.Path, "/"+b.secret+"/")
	if !ok {
		http.NotFound(w, r)
		return
	}
	slotID, subPath, hasSlash := strings.Cut(rest, "/")
	if !hasSlash {
		subPath = ""
	} else {
		subPath = "/" + subPath
	}
	b.mu.RLock()
	slot := b.slots[slotID]
	b.mu.RUnlock()
	if slot == nil || slot.endpoint == "" {
		http.NotFound(w, r)
		return
	}

	call := b.lookupCall(r.Header.Get(bridgeHeaderID))

	// Map Bifrost's provider-standard request path onto Folio's normalized endpoint root.
	upstreamURL := mapBridgeURL(slot.protocol, slot.endpoint, subPath)
	if r.URL.RawQuery != "" || (call != nil && len(call.extraQuery) > 0) {
		q, _ := url.ParseQuery(r.URL.RawQuery)
		if q == nil {
			q = url.Values{}
		}
		if call != nil {
			for k, v := range call.extraQuery {
				q.Set(k, v)
			}
		}
		if encoded := q.Encode(); encoded != "" {
			upstreamURL += "?" + encoded
		}
	}

	var reqBody []byte
	if r.Body != nil {
		var err error
		reqBody, err = io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "invalid request body", http.StatusBadRequest)
			return
		}
	}

	contentType := r.Header.Get("Content-Type")
	if len(reqBody) > 0 && strings.HasPrefix(strings.ToLower(contentType), "application/json") {
		if call != nil && call.stripStreamOptions {
			reqBody = stripJSONTopField(reqBody, "stream_options")
		}
		if call != nil && call.ensureInputArray {
			reqBody = ensureJSONInputArray(reqBody)
		}
		if call != nil && (len(call.openaiDetails) > 0 || call.stripToolIndex) {
			reqBody = patchOpenAIRequestMessages(reqBody, call.openaiDetails, call.stripToolIndex)
		}
		v := jsontext.Value(reqBody)
		if v.Canonicalize() == nil {
			reqBody = v
		}
	} else if len(reqBody) > 0 && call != nil && call.audioContentType != "" && strings.HasPrefix(strings.ToLower(contentType), "multipart/form-data") {
		reqBody = bytes.Replace(reqBody, []byte("Content-Type: application/octet-stream\r\n"), []byte("Content-Type: "+call.audioContentType+"\r\n"), 1)
	}

	outCtx := r.Context()
	if call != nil {
		outCtx = withLogMeta(outCtx, call.meta)
		call.mu.Lock()
		call.hasReqBody = len(reqBody) > 0
		call.mu.Unlock()
	}

	var bodyReader io.Reader
	if len(reqBody) > 0 {
		bodyReader = bytes.NewReader(reqBody)
	}
	outReq, err := http.NewRequestWithContext(outCtx, r.Method, upstreamURL, bodyReader)
	if err != nil {
		if call != nil {
			call.mu.Lock()
			call.transportErr = err
			call.mu.Unlock()
		}
		http.Error(w, "invalid upstream url", http.StatusBadGateway)
		return
	}
	copyUpstreamHeaders(outReq.Header, r.Header)

	res, err := slot.provider.client.Do(outReq)
	if err != nil {
		if call != nil {
			call.mu.Lock()
			call.transportErr = err
			call.mu.Unlock()
		}
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	defer res.Body.Close()

	if call != nil {
		call.mu.Lock()
		call.status = res.StatusCode
		call.retryAfter = retryAfter(res.Header)
		call.mu.Unlock()
	}

	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusCreated {
		reason, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
		if call != nil {
			call.mu.Lock()
			call.errorBody = reason
			call.mu.Unlock()
		}
		copyDownstreamHeaders(w.Header(), res.Header)
		w.WriteHeader(res.StatusCode)
		_, _ = w.Write(reason)
		return
	}

	limit := int64(maxAnswer)
	if call != nil && call.maxBytes > 0 {
		limit = call.maxBytes
	}

	wantsSSE := strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/event-stream")
	resCT := strings.ToLower(res.Header.Get("Content-Type"))

	// Some OpenAI/Anthropic/Gemini proxies ignore stream: true and return a single JSON body.
	// Convert it to SSE frames so Bifrost's streaming decoders parse it uniformly.
	if wantsSSE && strings.HasPrefix(resCT, "application/json") {
		lr := &io.LimitedReader{R: res.Body, N: limit + 1}
		body, readErr := io.ReadAll(lr)
		if lr.N == 0 {
			if call != nil {
				call.mu.Lock()
				call.budgetExceeded = true
				call.mu.Unlock()
			}
			http.Error(w, "response exceeded limit", http.StatusBadGateway)
			return
		}
		if readErr != nil {
			if call != nil {
				call.mu.Lock()
				call.streamErr = errCut
				call.mu.Unlock()
			}
			http.Error(w, "stream cut", http.StatusBadGateway)
			return
		}
		if call != nil && call.onActivity != nil {
			call.onActivity()
		}
		sse, convErr := jsonResponseToSSE(slot.protocol, body, call)
		if convErr != nil {
			if call != nil {
				call.mu.Lock()
				call.streamErr = convErr
				call.mu.Unlock()
			}
			http.Error(w, convErr.Error(), http.StatusBadGateway)
			return
		}
		copyDownstreamHeaders(w.Header(), res.Header)
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Del("Content-Length")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(sse)
		return
	}

	if wantsSSE {
		copyDownstreamHeaders(w.Header(), res.Header)
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Del("Content-Length")
		w.WriteHeader(http.StatusOK)
		pipeSSE(w, res.Body, slot.protocol, limit, call)
		return
	}

	// Non-streaming response: enforce hard byte cap and normalize 201 -> 200 for Bifrost.
	lr := &io.LimitedReader{R: res.Body, N: limit + 1}
	body, readErr := io.ReadAll(lr)
	if lr.N == 0 {
		if call != nil {
			call.mu.Lock()
			call.budgetExceeded = true
			call.mu.Unlock()
		}
		http.Error(w, "response exceeded limit", http.StatusBadGateway)
		return
	}
	if readErr != nil {
		if call != nil {
			call.mu.Lock()
			call.transportErr = readErr
			call.mu.Unlock()
		}
		http.Error(w, readErr.Error(), http.StatusBadGateway)
		return
	}
	if call != nil && call.captureBody {
		call.mu.Lock()
		call.rawBody = body
		call.mu.Unlock()
	}
	copyDownstreamHeaders(w.Header(), res.Header)
	w.Header().Del("Content-Length")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func mapBridgeURL(protocol ProviderProtocol, endpoint, subPath string) string {
	if protocol == ProviderProtocolOpenRouter && subPath == "/alpha/decisions" {
		return strings.TrimSuffix(endpoint, "/v1") + "/alpha/decisions"
	}
	return endpoint + mapBridgePath(protocol, subPath)
}

func mapBridgePath(protocol ProviderProtocol, subPath string) string {
	switch protocol {
	case ProviderProtocolOpenAI, ProviderProtocolOpenRouter:
		if subPath == "/alpha/decisions" {
			return "/decisions"
		}
		if subPath == "/v1" {
			return ""
		}
		if rest, ok := strings.CutPrefix(subPath, "/v1/"); ok {
			return "/" + rest
		}
	}
	return subPath
}

func stripJSONTopField(body []byte, field string) []byte {
	var obj map[string]jsontext.Value
	if json.Unmarshal(body, &obj) != nil {
		return body
	}
	if _, ok := obj[field]; !ok {
		return body
	}
	delete(obj, field)
	out, err := json.Marshal(obj)
	if err != nil {
		return body
	}
	return out
}

func ensureJSONInputArray(body []byte) []byte {
	var obj map[string]jsontext.Value
	if json.Unmarshal(body, &obj) != nil {
		return body
	}
	inRaw, ok := obj["input"]
	if !ok || inRaw.Kind() != '"' {
		return body
	}
	wrapped, err := json.Marshal([]jsontext.Value{inRaw})
	if err != nil {
		return body
	}
	obj["input"] = wrapped
	out, err := json.Marshal(obj)
	if err != nil {
		return body
	}
	return out
}

func patchOpenAIRequestMessages(body []byte, details map[int][]reasoningDetail, stripToolIndex bool) []byte {
	var obj map[string]jsontext.Value
	if json.Unmarshal(body, &obj) != nil {
		return body
	}
	var msgs []map[string]jsontext.Value
	if json.Unmarshal(obj["messages"], &msgs) != nil {
		return body
	}
	changed := false
	for i := range msgs {
		if d := details[i]; len(d) > 0 {
			if raw, err := json.Marshal(d); err == nil {
				msgs[i]["reasoning_details"] = raw
				changed = true
			}
		}
		if stripToolIndex {
			if tcRaw, ok := msgs[i]["tool_calls"]; ok {
				var tcs []map[string]jsontext.Value
				if json.Unmarshal(tcRaw, &tcs) == nil {
					tcChanged := false
					for j := range tcs {
						if _, hasIdx := tcs[j]["index"]; hasIdx {
							delete(tcs[j], "index")
							tcChanged = true
						}
					}
					if tcChanged {
						if raw, err := json.Marshal(tcs); err == nil {
							msgs[i]["tool_calls"] = raw
							changed = true
						}
					}
				}
				if cRaw, ok := msgs[i]["content"]; ok {
					trimmed := string(bytes.TrimSpace(cRaw))
					if trimmed == `""` || trimmed == "null" {
						delete(msgs[i], "content")
						changed = true
					}
				}
			}
		}
	}
	if !changed {
		return body
	}
	encoded, err := json.Marshal(msgs)
	if err != nil {
		return body
	}
	obj["messages"] = encoded
	out, err := json.Marshal(obj)
	if err != nil {
		return body
	}
	return out
}

func copyUpstreamHeaders(dst, src http.Header) {
	for k, vals := range src {
		switch http.CanonicalHeaderKey(k) {
		case "Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization",
			"Te", "Trailers", "Transfer-Encoding", "Upgrade", "Host", "Content-Length",
			"Accept-Encoding", bridgeHeaderID:
			continue
		}
		for _, v := range vals {
			dst.Add(k, v)
		}
	}
}

func copyDownstreamHeaders(dst, src http.Header) {
	for k, vals := range src {
		switch http.CanonicalHeaderKey(k) {
		case "Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization",
			"Te", "Trailers", "Transfer-Encoding", "Upgrade", "Content-Encoding":
			continue
		}
		for _, v := range vals {
			dst.Add(k, v)
		}
	}
}

// pipeSSE streams an upstream SSE response to Bifrost while tracking silence activity,
// hard response byte caps, post-finish trailing-usage deadlines, and provider-specific
// mid-stream conditions.
func pipeSSE(w http.ResponseWriter, src io.ReadCloser, protocol ProviderProtocol, limit int64, call *bridgeCall) {
	rc := http.NewResponseController(w)
	_ = rc.Flush()

	var countTimer *time.Timer
	var countExpired atomic.Bool
	defer func() {
		if countTimer != nil {
			countTimer.Stop()
		}
	}()
	armCountTimer := func() {
		if call == nil || call.countWait <= 0 || countTimer != nil {
			return
		}
		countTimer = time.AfterFunc(call.countWait, func() {
			countExpired.Store(true)
			_ = src.Close()
		})
	}
	emitSyntheticEnd := func() {
		if call == nil {
			return
		}
		call.mu.Lock()
		sawFinish := call.sawFinish
		sawDone := call.sawDone
		sawMessageStop := call.sawMessageStop
		call.mu.Unlock()
		if !sawFinish {
			return
		}
		switch protocol {
		case ProviderProtocolAnthropic:
			if !sawMessageStop {
				_, _ = io.WriteString(w, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
				_ = rc.Flush()
			}
		case ProviderProtocolOpenAI, ProviderProtocolOpenRouter:
			if !sawDone {
				_, _ = io.WriteString(w, "data: [DONE]\n\n")
				_ = rc.Flush()
			}
		}
	}

	var total int64
	reader := bufio.NewReaderSize(readerFunc(func(p []byte) (int, error) {
		n, err := src.Read(p)
		if n > 0 {
			total += int64(n)
			if total > limit {
				if call != nil {
					call.mu.Lock()
					call.budgetExceeded = true
					call.mu.Unlock()
				}
				return 0, errBudget
			}
			if call != nil && call.onActivity != nil {
				call.onActivity()
			}
		}
		return n, err
	}), 64<<10)

	var eventBuf bytes.Buffer
	flushEvent := func(lines []byte) bool {
		if len(lines) == 0 {
			return true
		}
		if call != nil {
			out, forward, stop := inspectSSEEvent(protocol, lines, call)
			call.mu.Lock()
			finished := call.sawFinish
			call.mu.Unlock()
			if finished {
				armCountTimer()
			}
			if !forward {
				if stop {
					emitSyntheticEnd()
				}
				return !stop
			}
			if _, err := w.Write(out); err != nil {
				return false
			}
			_ = rc.Flush()
			if stop {
				emitSyntheticEnd()
				return false
			}
			return true
		}
		if _, err := w.Write(lines); err != nil {
			return false
		}
		_ = rc.Flush()
		return true
	}

	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			eventBuf.Write(line)
			if bytes.Equal(line, []byte("\n")) || bytes.Equal(line, []byte("\r\n")) {
				ok := flushEvent(eventBuf.Bytes())
				eventBuf.Reset()
				if !ok {
					return
				}
			}
		}
		if err != nil {
			if eventBuf.Len() > 0 && !countExpired.Load() {
				if !bytes.HasSuffix(eventBuf.Bytes(), []byte("\n")) {
					eventBuf.WriteByte('\n')
				}
				eventBuf.WriteByte('\n')
				_ = flushEvent(eventBuf.Bytes())
			}
			if countExpired.Load() {
				emitSyntheticEnd()
				return
			}
			if err == io.EOF {
				emitSyntheticEnd()
				return
			}
			if !errors.Is(err, errBudget) && call != nil {
				call.mu.Lock()
				finished := call.sawFinish
				if !finished && call.streamErr == nil {
					call.streamErr = errCut
				}
				call.mu.Unlock()
				if finished {
					emitSyntheticEnd()
				}
			}
			return
		}
	}
}

// inspectSSEEvent inspects one raw SSE event block. It returns (out, forward, stop).
func inspectSSEEvent(protocol ProviderProtocol, raw []byte, call *bridgeCall) ([]byte, bool, bool) {
	var dataParts [][]byte
	hasEvent := false
	for line := range bytes.SplitSeq(raw, []byte("\n")) {
		line = bytes.TrimSuffix(line, []byte("\r"))
		if bytes.HasPrefix(line, []byte("event:")) {
			hasEvent = true
		}
		if payload, ok := bytes.CutPrefix(line, []byte("data:")); ok {
			payload = bytes.TrimSpace(payload)
			if len(payload) > 0 {
				dataParts = append(dataParts, payload)
			}
		}
	}
	if len(dataParts) == 0 {
		// Comment/keepalive or empty event: silence already reset in reader; forward cleanly.
		return raw, true, false
	}
	data := bytes.Join(dataParts, []byte("\n"))
	if bytes.Equal(data, []byte("[DONE]")) {
		call.mu.Lock()
		call.sawDone = true
		call.mu.Unlock()
		if protocol == ProviderProtocolAnthropic || protocol == ProviderProtocolGemini {
			// [DONE] is not an official terminal marker in Anthropic or Gemini streams.
			return nil, false, true
		}
		return raw, true, false
	}

	switch protocol {
	case ProviderProtocolGemini:
		fwd, stop := inspectGeminiSSE(data, call)
		return raw, fwd, stop
	case ProviderProtocolAnthropic:
		return inspectAnthropicSSE(raw, data, hasEvent, call)
	default:
		return inspectOpenAISSE(raw, data, call)
	}
}

func inspectGeminiSSE(data []byte, call *bridgeCall) (bool, bool) {
	if err := geminiChunkError(data); err != nil {
		call.mu.Lock()
		alreadyFinished := call.geminiFinished
		if !alreadyFinished && call.streamErr == nil {
			call.streamErr = err
		}
		call.mu.Unlock()
		return false, true
	}
	var resp gemini.GenerateContentResponse
	if json.Unmarshal(data, &resp) != nil {
		call.mu.Lock()
		alreadyFinished := call.geminiFinished
		if !alreadyFinished && call.streamErr == nil {
			call.streamErr = errProvider
		}
		call.mu.Unlock()
		return false, true
	}
	if u := geminiUsage(resp.UsageMetadata); u.Read+u.Written > 0 {
		call.mu.Lock()
		call.geminiUsage = u
		call.mu.Unlock()
	}
	if finErr := geminiFinishError(&resp); finErr != nil {
		call.mu.Lock()
		if finErr == errBlocked {
			call.geminiBlocked = true
		} else {
			call.geminiMalformed = true
		}
		if call.streamErr == nil {
			call.streamErr = finErr
		}
		call.mu.Unlock()
		return false, true
	}
	if len(resp.Candidates) == 0 || resp.Candidates[0] == nil {
		// Bare usage-only chunk: Bifrost's Gemini stream converter treats an empty
		// candidates slice as FinishReasonMalformedFunctionCall and terminates early.
		// Hold the usage on call and keep streaming.
		return false, false
	}
	call.mu.Lock()
	call.geminiSawAnswer = true
	switch resp.Candidates[0].FinishReason {
	case gemini.FinishReasonStop:
		call.geminiFinished = true
		call.sawFinish = true
	case gemini.FinishReasonMaxTokens:
		call.geminiFinished = true
		call.geminiCut = true
		call.sawFinish = true
	}
	call.mu.Unlock()
	return true, false
}

func inspectAnthropicSSE(raw, data []byte, hasEvent bool, call *bridgeCall) ([]byte, bool, bool) {
	var env struct {
		Type  string `json:"type"`
		Delta *struct {
			StopReason string `json:"stop_reason"`
		} `json:"delta"`
		Error *struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(data, &env) != nil {
		call.mu.Lock()
		alreadyFinished := call.sawFinish
		if !alreadyFinished && call.streamErr == nil {
			call.streamErr = errProvider
		}
		call.mu.Unlock()
		return nil, false, true
	}
	if env.Type == "error" && env.Error != nil {
		call.mu.Lock()
		alreadyFinished := call.sawFinish
		if !alreadyFinished && call.streamErr == nil {
			call.streamErr = classifyAnthropicStreamError(env.Error.Type, env.Error.Message)
		}
		call.mu.Unlock()
		return nil, false, true
	}
	if env.Type == "message_delta" && env.Delta != nil && env.Delta.StopReason != "" {
		call.mu.Lock()
		call.sawFinish = true
		call.mu.Unlock()
	}
	if env.Type == "message_stop" {
		call.mu.Lock()
		call.sawMessageStop = true
		call.mu.Unlock()
	}
	if !hasEvent && env.Type != "" {
		var out bytes.Buffer
		out.Grow(len("event: ") + len(env.Type) + 1 + len(raw))
		out.WriteString("event: ")
		out.WriteString(env.Type)
		out.WriteByte('\n')
		out.Write(raw)
		return out.Bytes(), true, false
	}
	return raw, true, false
}

func inspectOpenAISSE(raw, data []byte, call *bridgeCall) ([]byte, bool, bool) {
	var env struct {
		Choices []struct {
			FinishReason string         `json:"finish_reason"`
			Delta        jsontext.Value `json:"delta"`
			Message      jsontext.Value `json:"message"`
		} `json:"choices"`
		Error any `json:"error"`
	}
	if json.Unmarshal(data, &env) != nil {
		call.mu.Lock()
		alreadyFinished := call.sawFinish
		if !alreadyFinished && call.streamErr == nil {
			call.streamErr = errProvider
		}
		call.mu.Unlock()
		return nil, false, true
	}
	if env.Error != nil {
		call.mu.Lock()
		alreadyFinished := call.sawFinish
		if !alreadyFinished && call.streamErr == nil {
			if tooLong(data) {
				call.streamErr = errTooLong
			} else {
				call.streamErr = reported(env.Error)
			}
		}
		call.mu.Unlock()
		return nil, false, true
	}
	if len(env.Choices) > 0 {
		if env.Choices[0].FinishReason != "" {
			call.mu.Lock()
			call.sawFinish = true
			call.mu.Unlock()
		}
		rawPart := env.Choices[0].Delta
		if len(rawPart) == 0 {
			rawPart = env.Choices[0].Message
		}
		if len(rawPart) > 0 && bytes.Contains(rawPart, []byte(`"reasoning_details"`)) {
			var part struct {
				Details []reasoningDetail `json:"reasoning_details"`
			}
			if json.Unmarshal(rawPart, &part) == nil && len(part.Details) > 0 {
				call.mu.Lock()
				call.openaiReasoning.add(reasoning{Details: part.Details})
				call.mu.Unlock()
			}
		}
	}
	needsDeltaNorm := false
	for _, c := range env.Choices {
		if len(c.Message) > 0 && len(c.Delta) == 0 {
			needsDeltaNorm = true
			break
		}
	}
	if needsDeltaNorm {
		if normalized := normalizeOpenAIMessageChunk(data); normalized != nil {
			var out bytes.Buffer
			out.WriteString("data: ")
			out.Write(normalized)
			out.WriteString("\n\n")
			return out.Bytes(), true, false
		}
	}
	return raw, true, false
}

func normalizeOpenAIMessageChunk(data []byte) []byte {
	var obj map[string]jsontext.Value
	if json.Unmarshal(data, &obj) != nil {
		return nil
	}
	var choices []map[string]jsontext.Value
	if json.Unmarshal(obj["choices"], &choices) != nil {
		return nil
	}
	for i := range choices {
		if msg, hasMsg := choices[i]["message"]; hasMsg {
			if _, hasDelta := choices[i]["delta"]; !hasDelta {
				choices[i]["delta"] = msg
			}
			delete(choices[i], "message")
		}
	}
	encoded, err := json.Marshal(choices)
	if err != nil {
		return nil
	}
	obj["choices"] = encoded
	out, err := json.Marshal(obj)
	if err != nil {
		return nil
	}
	return out
}

func classifyAnthropicStreamError(errType, msg string) error {
	if tooLong([]byte(msg)) {
		return errTooLong
	}
	switch errType {
	case "overloaded_error":
		return statusError{code: 529}
	case "rate_limit_error":
		return statusError{code: http.StatusTooManyRequests}
	case "authentication_error":
		return statusError{code: http.StatusUnauthorized}
	case "permission_error":
		return statusError{code: http.StatusForbidden}
	case "not_found_error":
		return statusError{code: http.StatusNotFound}
	case "invalid_request_error":
		return statusError{code: http.StatusBadRequest}
	case "api_error":
		return statusError{code: http.StatusInternalServerError}
	}
	return errProvider
}

// jsonResponseToSSE converts a non-streaming JSON chat response (from a proxy that
// ignored stream: true) into valid SSE frames for Bifrost's streaming parsers.
func jsonResponseToSSE(protocol ProviderProtocol, body []byte, call *bridgeCall) ([]byte, error) {
	body = bytes.TrimSpace(body)
	switch protocol {
	case ProviderProtocolGemini:
		var compacted bytes.Buffer
		if err := compactJSON(&compacted, body); err != nil {
			return nil, errProvider
		}
		if call != nil {
			forward, _ := inspectGeminiSSE(compacted.Bytes(), call)
			if !forward {
				if call.streamErr != nil {
					return nil, call.streamErr
				}
				return nil, errIncomplete
			}
		}
		return append(append([]byte("data: "), compacted.Bytes()...), "\n\n"...), nil

	case ProviderProtocolAnthropic:
		return anthropicJSONToSSE(body, call)

	default:
		return openAIJSONToSSE(body, call)
	}
}

func compactJSON(dst *bytes.Buffer, src []byte) error {
	v := jsontext.Value(bytes.Clone(src))
	if err := v.Compact(); err != nil {
		return err
	}
	dst.Write(v)
	return nil
}

func openAIJSONToSSE(body []byte, call *bridgeCall) ([]byte, error) {
	var raw map[string]jsontext.Value
	if json.Unmarshal(body, &raw) != nil {
		return nil, errProvider
	}
	if errVal, ok := raw["error"]; ok && len(bytes.TrimSpace(errVal)) > 0 && string(bytes.TrimSpace(errVal)) != "null" {
		if tooLong(body) {
			return nil, errTooLong
		}
		var errObj any
		_ = json.Unmarshal(errVal, &errObj)
		return nil, reported(errObj)
	}
	var choices []map[string]jsontext.Value
	if cRaw, ok := raw["choices"]; ok {
		if json.Unmarshal(cRaw, &choices) != nil {
			return nil, errProvider
		}
		for i := range choices {
			if msg, hasMsg := choices[i]["message"]; hasMsg {
				if _, hasDelta := choices[i]["delta"]; !hasDelta {
					choices[i]["delta"] = msg
				}
				delete(choices[i], "message")
			}
		}
		if encoded, err := json.Marshal(choices); err == nil {
			raw["choices"] = encoded
		}
	}
	chunk, err := json.Marshal(raw)
	if err != nil {
		return nil, errProvider
	}
	if call != nil {
		call.mu.Lock()
		call.sawDone = true
		if len(choices) > 0 {
			var fr string
			if json.Unmarshal(choices[0]["finish_reason"], &fr) == nil && fr != "" {
				call.sawFinish = true
			}
		}
		call.mu.Unlock()
	}
	var out bytes.Buffer
	out.WriteString("data: ")
	out.Write(chunk)
	out.WriteString("\n\ndata: [DONE]\n\n")
	return out.Bytes(), nil
}

func anthropicJSONToSSE(body []byte, call *bridgeCall) ([]byte, error) {
	var msg struct {
		ID         string `json:"id"`
		Role       string `json:"role"`
		Model      string `json:"model"`
		StopReason string `json:"stop_reason"`
		Content    []struct {
			Type      string         `json:"type"`
			Text      string         `json:"text,omitempty"`
			Thinking  string         `json:"thinking,omitempty"`
			Signature string         `json:"signature,omitempty"`
			ID        string         `json:"id,omitempty"`
			Name      string         `json:"name,omitempty"`
			Input     jsontext.Value `json:"input,omitempty"`
		} `json:"content"`
		Usage jsontext.Value `json:"usage"`
		Error *struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &msg) != nil {
		return nil, errProvider
	}
	if msg.Error != nil {
		return nil, classifyAnthropicStreamError(msg.Error.Type, msg.Error.Message)
	}
	var out bytes.Buffer
	emit := func(eventType string, payload any) {
		raw, err := json.Marshal(payload)
		if err != nil {
			return
		}
		fmt.Fprintf(&out, "event: %s\ndata: %s\n\n", eventType, raw)
	}
	startMsg := map[string]any{
		"id":    msg.ID,
		"role":  msg.Role,
		"model": msg.Model,
	}
	if len(msg.Usage) > 0 {
		startMsg["usage"] = msg.Usage
	}
	emit("message_start", map[string]any{"type": "message_start", "message": startMsg})
	for i, b := range msg.Content {
		switch b.Type {
		case "text":
			emit("content_block_start", map[string]any{"type": "content_block_start", "index": i, "content_block": map[string]any{"type": "text", "text": ""}})
			if b.Text != "" {
				emit("content_block_delta", map[string]any{"type": "content_block_delta", "index": i, "delta": map[string]any{"type": "text_delta", "text": b.Text}})
			}
			emit("content_block_stop", map[string]any{"type": "content_block_stop", "index": i})
		case "thinking":
			emit("content_block_start", map[string]any{"type": "content_block_start", "index": i, "content_block": map[string]any{"type": "thinking", "thinking": ""}})
			if b.Thinking != "" {
				emit("content_block_delta", map[string]any{"type": "content_block_delta", "index": i, "delta": map[string]any{"type": "thinking_delta", "thinking": b.Thinking}})
			}
			if b.Signature != "" {
				emit("content_block_delta", map[string]any{"type": "content_block_delta", "index": i, "delta": map[string]any{"type": "signature_delta", "signature": b.Signature}})
			}
			emit("content_block_stop", map[string]any{"type": "content_block_stop", "index": i})
		case "tool_use":
			emit("content_block_start", map[string]any{"type": "content_block_start", "index": i, "content_block": map[string]any{"type": "tool_use", "id": b.ID, "name": b.Name}})
			if len(b.Input) > 0 {
				emit("content_block_delta", map[string]any{"type": "content_block_delta", "index": i, "delta": map[string]any{"type": "input_json_delta", "partial_json": string(b.Input)}})
			}
			emit("content_block_stop", map[string]any{"type": "content_block_stop", "index": i})
		}
	}
	deltaPayload := map[string]any{
		"type":  "message_delta",
		"delta": map[string]any{"stop_reason": msg.StopReason},
	}
	if len(msg.Usage) > 0 {
		deltaPayload["usage"] = msg.Usage
	}
	emit("message_delta", deltaPayload)
	emit("message_stop", map[string]any{"type": "message_stop"})
	if call != nil && msg.StopReason != "" {
		call.mu.Lock()
		call.sawFinish = true
		call.mu.Unlock()
	}
	return out.Bytes(), nil
}
