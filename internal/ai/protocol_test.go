package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"image"
	"image/color"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/secrets"
	"folio/internal/tools"
	"folio/internal/vault"

	"github.com/maximhq/bifrost/core/providers/anthropic"
	"github.com/maximhq/bifrost/core/providers/gemini"
	"github.com/maximhq/bifrost/core/schemas"
)

func tinyPNG(t *testing.T, c color.Color) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	for y := range 4 {
		for x := range 4 {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestResolveProtocolAndNormalization(t *testing.T) {
	cases := []struct {
		raw      ProviderProtocol
		url      string
		wantProt ProviderProtocol
		wantURL  string
	}{
		{"", "https://openrouter.ai/api/v1", ProviderProtocolOpenRouter, "https://openrouter.ai/api/v1"},
		{ProviderProtocolAuto, "https://openrouter.ai/api", ProviderProtocolOpenRouter, "https://openrouter.ai/api/v1"},
		{"", "https://openrouter.ai", ProviderProtocolOpenRouter, "https://openrouter.ai/api/v1"},
		{"", "https://api.anthropic.com", ProviderProtocolAnthropic, "https://api.anthropic.com"},
		{"", "https://api.anthropic.com/v1", ProviderProtocolAnthropic, "https://api.anthropic.com"},
		{"", "https://generativelanguage.googleapis.com", ProviderProtocolGemini, "https://generativelanguage.googleapis.com/v1beta"},
		{"", "https://generativelanguage.googleapis.com/v1beta", ProviderProtocolGemini, "https://generativelanguage.googleapis.com/v1beta"},
		{"", "https://generativelanguage.googleapis.com/v1beta/openai", ProviderProtocolGemini, "https://generativelanguage.googleapis.com/v1beta"},
		{ProviderProtocolOpenAI, "https://generativelanguage.googleapis.com/v1beta/openai", ProviderProtocolOpenAI, "https://generativelanguage.googleapis.com/v1beta/openai"},
		{ProviderProtocolAnthropic, "https://proxy.example.com/anthropic/v1", ProviderProtocolAnthropic, "https://proxy.example.com/anthropic"},
		{ProviderProtocolGemini, "https://proxy.example.com/gemini/v1beta/openai", ProviderProtocolGemini, "https://proxy.example.com/gemini/v1beta"},
		{"", "http://127.0.0.1:8317/v1", ProviderProtocolOpenAI, "http://127.0.0.1:8317/v1"},
	}
	for _, tc := range cases {
		gotProt, gotURL := resolveProtocol(tc.raw, tc.url)
		if gotProt != tc.wantProt || gotURL != tc.wantURL {
			t.Errorf("resolveProtocol(%q, %q) = (%q, %q), want (%q, %q)", tc.raw, tc.url, gotProt, gotURL, tc.wantProt, tc.wantURL)
		}
	}
}

func TestParseProvidersProtocolValidation(t *testing.T) {
	list, err := ParseProviders(`[{"name":"claude","url":"https://api.anthropic.com","protocol":"anthropic","key":"k"},{"name":"gem","url":"https://generativelanguage.googleapis.com/v1beta","protocol":"gemini","key":"k"}]`)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(list) != 2 || list[0].Protocol != ProviderProtocolAnthropic || list[1].Protocol != ProviderProtocolGemini {
		t.Fatalf("unexpected providers: %+v", list)
	}
	if _, err := ParseProviders(`[{"name":"bad","url":"https://example.com","protocol":"soap","key":"secret-key"}]`); err == nil || strings.Contains(err.Error(), "secret-key") {
		t.Fatalf("expected clean error without key, got: %v", err)
	}
}

func TestHardenedTransportBlocksRedirectsAndProxies(t *testing.T) {
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:1")

	var hitTarget atomic.Bool
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitTarget.Store(true)
		io.WriteString(w, `{"models":[{"name":"models/gemini-2.5-flash","supportedGenerationMethods":["generateContent"]}]}`)
	}))
	defer target.Close()

	redir := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer redir.Close()

	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, addr)
	}
	ap := newAnthropic(redir.URL, "sk-ant-secret", "", 1<<20, dial)
	if tr := ap.client.Transport.(*http.Transport); tr.Proxy != nil {
		t.Fatal("anthropic transport must disable env proxy")
	}
	if _, err := ap.listModels(t.Context()); err == nil || hitTarget.Load() {
		t.Fatalf("anthropic followed redirect or leaked: err=%v hit=%v", err, hitTarget.Load())
	}

	gp := newGemini(redir.URL, "AIza-secret", "", 1<<20, dial)
	if tr := gp.client.Transport.(*http.Transport); tr.Proxy != nil {
		t.Fatal("gemini transport must disable env proxy")
	}
	if _, err := gp.listModels(t.Context()); err == nil || hitTarget.Load() {
		t.Fatalf("gemini followed redirect or leaked: err=%v hit=%v", err, hitTarget.Load())
	}

	// SafeDialer blocks loopback when not listed in LOCAL_HOSTS.
	blocked := newGemini(target.URL, "AIza-secret", "", 1<<20, secrets.SafeDialer(nil))
	if _, err := blocked.listModels(t.Context()); err == nil || hitTarget.Load() {
		t.Fatalf("SafeDialer allowed non-allowlisted loopback: err=%v hit=%v", err, hitTarget.Load())
	}
}

func TestAnthropicListModelsPaginationAndCapabilities(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-api-key") != "sk-ant-test" || r.Header.Get("Authorization") != "" || r.Header.Get("anthropic-version") != anthropicAPIVersion {
			w.WriteHeader(401)
			return
		}
		if r.URL.Query().Get("after_id") == "" {
			io.WriteString(w, `{
				"data":[{
					"id":"claude-opus-4-6",
					"type":"model",
					"display_name":"Claude Opus 4.6",
					"created_at":"2026-01-01T00:00:00Z",
					"max_input_tokens":1000000,
					"capabilities":{"thinking":{"types":{"adaptive":{"supported":true},"disabled":{"supported":false}}}}
				}],
				"has_more":true,
				"last_id":"claude-opus-4-6"
			}`)
			return
		}
		io.WriteString(w, `{
			"data":[{
				"id":"claude-haiku-4-5",
				"type":"model",
				"display_name":"Claude Haiku 4.5",
				"created_at":"2026-01-01T00:00:00Z",
				"max_input_tokens":200000,
				"capabilities":{"thinking":{"types":{"enabled":{"supported":true},"disabled":{"supported":true}}}}
			}],
			"has_more":false
		}`)
	}))
	defer srv.Close()

	p := newAnthropic(srv.URL, "sk-ant-test", "", 1<<20, nil)
	models, err := p.listModels(t.Context())
	if err != nil {
		t.Fatalf("listModels failed: %v", err)
	}
	if len(models) != 2 {
		t.Fatalf("want 2 models, got %+v", models)
	}
	opus, haiku := models[0], models[1]
	if !opus.Chat || opus.Image || opus.Voice || opus.Window != 1000000 || !slices.Equal(opus.Levels, []string{"low", "medium", "high", "max"}) {
		t.Errorf("unexpected opus entry: %+v", opus)
	}
	if !haiku.Chat || haiku.Image || haiku.Voice || haiku.Window != 200000 || !slices.Equal(haiku.Levels, []string{"none", "low", "medium", "high"}) {
		t.Errorf("unexpected haiku entry: %+v", haiku)
	}

	// Real Anthropic /v1/models EffortCapability object format (low/medium/high/xhigh/max).
	for _, tc := range []struct {
		name string
		raw  string
		want []string
	}{
		{
			name: "opus 4.7 with xhigh and max",
			raw:  `{"thinking":{"supported":true,"types":{"adaptive":{"supported":true},"enabled":{"supported":false}}},"effort":{"supported":true,"low":{"supported":true},"medium":{"supported":true},"high":{"supported":true},"xhigh":{"supported":true},"max":{"supported":true}}}`,
			want: []string{"none", "low", "medium", "high", "xhigh", "max"},
		},
		{
			name: "model without max effort",
			raw:  `{"thinking":{"supported":true,"types":{"adaptive":{"supported":true}}},"effort":{"supported":true,"low":{"supported":true},"medium":{"supported":true},"high":{"supported":true},"xhigh":{"supported":false},"max":{"supported":false}}}`,
			want: []string{"none", "low", "medium", "high"},
		},
		{
			name: "thinking unsupported",
			raw:  `{"thinking":{"supported":false},"effort":{"supported":false}}`,
			want: []string{},
		},
		{
			name: "effort unsupported but budget thinking enabled",
			raw:  `{"thinking":{"supported":true,"types":{"enabled":{"supported":true}}},"effort":{"supported":false,"max":{"supported":true}}}`,
			want: []string{"none", "low", "medium", "high"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := parseAnthropicThinkingLevels([]byte(tc.raw))
			if !slices.Equal(got, tc.want) {
				t.Fatalf("parseAnthropicThinkingLevels = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestAnthropicCompleteStreamToolsCachingAndStrip(t *testing.T) {
	var calls atomic.Int32
	var payloads [][]byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/messages" || r.Header.Get("x-api-key") != "sk-ant-test" || r.Header.Get("Authorization") != "" {
			w.WriteHeader(401)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		payloads = append(payloads, raw)
		n := calls.Add(1)
		// First request: simulate a proxy that rejects cache_control.
		if n == 1 && bytes.Contains(raw, []byte("cache_control")) {
			w.WriteHeader(400)
			io.WriteString(w, `{"type":"error","error":{"type":"invalid_request_error","message":"unknown field: cache_control"}}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if n == 2 {
			io.WriteString(w, ""+
				"event: message_start\n"+
				`data: {"type":"message_start","message":{"id":"msg_1","role":"assistant","usage":{"input_tokens":10,"cache_read_input_tokens":40,"cache_creation_input_tokens":5,"output_tokens":0}}}`+"\n\n"+
				"event: content_block_start\n"+
				`data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}`+"\n\n"+
				"event: content_block_delta\n"+
				`data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Let me check."}}`+"\n\n"+
				"event: content_block_delta\n"+
				`data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-abc"}}`+"\n\n"+
				"event: content_block_stop\n"+
				`data: {"type":"content_block_stop","index":0}`+"\n\n"+
				"event: content_block_start\n"+
				`data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}`+"\n\n"+
				"event: content_block_delta\n"+
				`data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Checking "}}`+"\n\n"+
				"event: content_block_stop\n"+
				`data: {"type":"content_block_stop","index":1}`+"\n\n"+
				"event: content_block_start\n"+
				`data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"call_1","name":"read_note"}}`+"\n\n"+
				"event: content_block_delta\n"+
				`data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"id\":\"a\"}"}}`+"\n\n"+
				"event: content_block_stop\n"+
				`data: {"type":"content_block_stop","index":2}`+"\n\n"+
				"event: message_delta\n"+
				`data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":12}}`+"\n\n"+
				"event: message_stop\n"+
				`data: {"type":"message_stop"}`+"\n\n")
			return
		}
		io.WriteString(w, ""+
			"event: message_start\n"+
			`data: {"type":"message_start","message":{"id":"msg_2","role":"assistant","usage":{"input_tokens":50,"output_tokens":0}}}`+"\n\n"+
			"event: content_block_start\n"+
			`data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`+"\n\n"+
			"event: content_block_delta\n"+
			`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Done."}}`+"\n\n"+
			"event: content_block_stop\n"+
			`data: {"type":"content_block_stop","index":0}`+"\n\n"+
			"event: message_delta\n"+
			`data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}`+"\n\n"+
			"event: message_stop\n"+
			`data: {"type":"message_stop"}`+"\n\n")
	}))
	defer srv.Close()

	p := newAnthropic(srv.URL, "sk-ant-test", "", 1<<20, nil)
	req := completionRequest{
		Model:           "claude-sonnet-4-6",
		ReasoningEffort: "low",
		Messages:        []message{{Role: "system", Content: "Be brief."}, {Role: "user", Content: "Hi"}},
		Tools:           []toolSpec{{Name: "read_note", Description: "Read a note", Parameters: jsontext.Value(`{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}`)}},
	}
	var streamed strings.Builder
	out, err := p.complete(t.Context(), req, func(s string) { streamed.WriteString(s) })
	if err != nil {
		t.Fatalf("complete failed: %v", err)
	}
	if streamed.String() != "Checking " || out.Content != "Checking " {
		t.Errorf("unexpected content: streamed=%q out=%q", streamed.String(), out.Content)
	}
	if out.Used.Read != 55 || out.Used.Cached != 40 || out.Used.Kept != 5 || out.Used.Written != 12 {
		t.Errorf("unexpected usage: %+v", out.Used)
	}
	if len(out.ToolCalls) != 1 || out.ToolCalls[0].ID != "call_1" || out.ToolCalls[0].Function.Name != "read_note" || out.ToolCalls[0].Function.Arguments != `{"id":"a"}` {
		t.Errorf("unexpected tool calls: %+v", out.ToolCalls)
	}
	if len(out.Details) == 0 {
		t.Fatalf("expected thinking details with signature, got none")
	}

	// Second call must skip cache_control automatically and send deterministic bytes.
	req2 := req
	req2.Messages = append(slices.Clone(req.Messages),
		message{Role: "assistant", Content: out.Content, ToolCalls: out.ToolCalls, reasoning: out.reasoning},
		message{Role: "tool", ToolCallID: "call_1", Content: "hello"},
	)
	out2, err := p.complete(t.Context(), req2, nil)
	if err != nil {
		t.Fatalf("second complete failed: %v", err)
	}
	if out2.Content != "Done." || out2.Used.Read != 50 || out2.Used.Written != 3 {
		t.Errorf("unexpected second output: %+v", out2)
	}
	if calls.Load() != 3 {
		t.Fatalf("expected 3 HTTP calls (cache_control retry + cached skip), got %d", calls.Load())
	}
	if bytes.Contains(payloads[2], []byte("cache_control")) {
		t.Errorf("expected cache_control to stay stripped on model")
	}
	// First call and unsupported operations.
	if _, err := p.generateImage(t.Context(), "claude-sonnet-4-6", "hi", nil); err == nil {
		t.Error("expected Anthropic generateImage error")
	}
	if _, err := p.transcribe(t.Context(), "claude-sonnet-4-6", sound{[]byte("abc"), "mp3"}); err == nil {
		t.Error("expected Anthropic transcribe error")
	}
}

func TestAnthropicCatalogRejectsKeyLeak(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"data":[{"id":"secret-key-123","type":"model"}],"has_more":false}`)
	}))
	defer srv.Close()

	p := newAnthropic(srv.URL, "secret-key-123", "", 1<<20, nil)
	if _, err := p.listModels(t.Context()); err == nil {
		t.Fatal("expected catalog containing API key to be rejected")
	}
}

func TestGeminiListModelsCapabilityFiltering(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-goog-api-key") != "AIza-test" || r.URL.Query().Get("key") != "" {
			w.WriteHeader(401)
			return
		}
		if r.URL.Query().Get("pageToken") == "" {
			io.WriteString(w, `{
				"models":[
					{"name":"models/gemini-2.5-flash","inputTokenLimit":1048576,"supportedGenerationMethods":["generateContent"],"thinking":true},
					{"name":"models/gemini-2.5-pro","inputTokenLimit":1048576,"supportedGenerationMethods":["generateContent"],"thinking":true},
					{"name":"models/gemini-3-flash-preview","inputTokenLimit":1048576,"supportedGenerationMethods":["generateContent"],"thinking":true},
					{"name":"models/gemini-2.5-flash-image","inputTokenLimit":32768,"supportedGenerationMethods":["generateContent"]},
					{"name":"models/imagen-3.0-generate-002","supportedGenerationMethods":["predict"]}
				],
				"nextPageToken":"p2"
			}`)
			return
		}
		io.WriteString(w, `{
			"models":[
				{"name":"models/text-embedding-004","supportedGenerationMethods":["embedContent"]},
				{"name":"models/gemini-2.5-flash-preview-tts","supportedGenerationMethods":["generateContent"]},
				{"name":"models/gemma-3-27b-it","inputTokenLimit":128000,"supportedGenerationMethods":["generateContent"]}
			]
		}`)
	}))
	defer srv.Close()

	p := newGemini(srv.URL+"/v1beta", "AIza-test", "", 1<<20, nil)
	models, err := p.listModels(t.Context())
	if err != nil {
		t.Fatalf("listModels failed: %v", err)
	}
	byID := make(map[string]AvailableModel, len(models))
	for _, m := range models {
		byID[m.ID] = m
	}
	check := func(id string, chat, img, voice bool, win int, levels []string) {
		t.Helper()
		m, ok := byID[id]
		if !ok {
			t.Fatalf("missing model %s", id)
		}
		if m.Chat != chat || m.Image != img || m.Voice != voice || m.Window != win || !slices.Equal(m.Levels, levels) {
			t.Errorf("%s = %+v, want chat=%v img=%v voice=%v win=%d levels=%v", id, m, chat, img, voice, win, levels)
		}
	}
	check("gemini-2.5-flash", true, false, true, 1048576, []string{"none", "low", "medium", "high"})
	check("gemini-2.5-pro", true, false, true, 1048576, []string{"low", "medium", "high"})
	check("gemini-3-flash-preview", true, false, true, 1048576, []string{"minimal", "low", "medium", "high"})
	check("gemini-2.5-flash-image", false, true, false, 32768, []string{})
	check("imagen-3.0-generate-002", false, true, false, 0, []string{})
	check("text-embedding-004", false, false, false, 0, []string{})
	check("gemini-2.5-flash-preview-tts", false, false, false, 0, []string{})
	check("gemma-3-27b-it", true, false, false, 128000, []string{})
}

func TestGeminiCompleteStreamThoughtSignatureAndCaching(t *testing.T) {
	longSig := bytes.Repeat([]byte{0x42}, 300) // > 256 bytes to verify ID stays short
	longSigB64 := base64.StdEncoding.EncodeToString(longSig)

	var seenBodies []string
	var callNum atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-goog-api-key") != "AIza-test" || r.URL.Query().Get("key") != "" {
			w.WriteHeader(401)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		seenBodies = append(seenBodies, string(raw))
		n := callNum.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		if n == 1 {
			io.WriteString(w, `data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Thinking...","thought":true},{"functionCall":{"id":"fc1","name":"read_note","args":{"id":"n1"}},"thoughtSignature":"`+longSigB64+`"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":100,"cachedContentTokenCount":60,"candidatesTokenCount":15,"thoughtsTokenCount":5}}`+"\n\n")
			return
		}
		io.WriteString(w, `data: {"candidates":[{"content":{"role":"model","parts":[{"text":"All done."}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":120,"cachedContentTokenCount":80,"candidatesTokenCount":4}}`+"\n\n")
	}))
	defer srv.Close()

	p := newGemini(srv.URL+"/v1beta", "AIza-test", "", 1<<20, nil)
	img := tinyPNG(t, color.RGBA{10, 20, 30, 255})
	req := completionRequest{
		Model:           "gemini-3-flash-preview",
		ReasoningEffort: "minimal",
		Messages: []message{
			{Role: "system", Content: "System text"},
			{Role: "user", Content: []contentPart{textPart("Look"), imagePart("image/png", img)}},
		},
		Tools: []toolSpec{{Name: "read_note", Description: "Read", Parameters: jsontext.Value(`{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}`)}},
	}
	out, err := p.complete(t.Context(), req, nil)
	if err != nil {
		t.Fatalf("gemini complete failed: %v", err)
	}
	if len(out.ToolCalls) != 1 || out.ToolCalls[0].ID != "fc1" || len(out.ToolCalls[0].ID) > 256 {
		t.Fatalf("expected short tool call ID fc1, got %+v", out.ToolCalls)
	}
	if out.Used.Read != 100 || out.Used.Cached != 60 || out.Used.Written != 20 {
		t.Errorf("unexpected usage: %+v", out.Used)
	}
	if !strings.Contains(seenBodies[0], `"thinkingLevel":"minimal"`) {
		t.Errorf("expected thinkingLevel minimal in request, got %s", seenBodies[0])
	}

	// Second turn replays the thoughtSignature back to Gemini without bloating call.ID.
	req2 := req
	req2.Messages = append(slices.Clone(req.Messages),
		message{Role: "assistant", ToolCalls: out.ToolCalls, reasoning: out.reasoning},
		message{Role: "tool", ToolCallID: "fc1", Content: `{"text":"note"}`},
	)
	out2, err := p.complete(t.Context(), req2, nil)
	if err != nil {
		t.Fatalf("gemini second complete failed: %v", err)
	}
	if out2.Content != "All done." || out2.Used.Cached != 80 {
		t.Errorf("unexpected second output: %+v", out2)
	}
	if !strings.Contains(seenBodies[1], `"thoughtSignature":"`+longSigB64+`"`) {
		t.Errorf("expected thoughtSignature replayed in second request, got %s", seenBodies[1])
	}
	if !strings.Contains(seenBodies[1], `"functionResponse":{"id":"fc1","name":"read_note"`) {
		t.Errorf("expected functionResponse paired with read_note name, got %s", seenBodies[1])
	}
}

func TestGeminiImageGenerationEditAndImagen(t *testing.T) {
	srcBytes := tinyPNG(t, color.RGBA{255, 0, 0, 255})
	dstBytes := tinyPNG(t, color.RGBA{0, 255, 0, 255})
	dstB64 := base64.StdEncoding.EncodeToString(dstBytes)

	var lastPath, lastBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-goog-api-key") != "AIza-test" {
			w.WriteHeader(401)
			return
		}
		lastPath = r.URL.Path
		b, _ := io.ReadAll(r.Body)
		lastBody = string(b)
		if strings.HasSuffix(r.URL.Path, ":predict") {
			io.WriteString(w, `{"predictions":[{"bytesBase64Encoded":"`+dstB64+`","mimeType":"image/png"}]}`)
			return
		}
		io.WriteString(w, `{"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"image/png","data":"`+dstB64+`"}}]}}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":120}}`)
	}))
	defer srv.Close()

	p := newGemini(srv.URL+"/v1beta", "AIza-test", "", 1<<20, nil)
	// Gemini generate.
	pic, err := p.generateImage(t.Context(), "gemini-2.5-flash-image", "A green square", nil)
	if err != nil || !bytes.Equal(pic.data, dstBytes) || lastPath != "/v1beta/models/gemini-2.5-flash-image:generateContent" {
		t.Fatalf("gemini image gen failed: err=%v path=%s", err, lastPath)
	}
	// Gemini edit.
	srcPic, ok := parsePicture(srcBytes)
	if !ok {
		t.Fatal("failed to parse src png")
	}
	edited, err := p.generateImage(t.Context(), "gemini-2.5-flash-image", "Turn green", &srcPic)
	if err != nil || !bytes.Equal(edited.data, dstBytes) || !strings.Contains(lastBody, base64.StdEncoding.EncodeToString(srcBytes)) {
		t.Fatalf("gemini image edit failed: err=%v body=%s", err, lastBody)
	}
	// Imagen predict.
	imagenPic, err := p.generateImage(t.Context(), "imagen-3.0-generate-002", "A green square", nil)
	if err != nil || !bytes.Equal(imagenPic.data, dstBytes) || lastPath != "/v1beta/models/imagen-3.0-generate-002:predict" {
		t.Fatalf("imagen gen failed: err=%v path=%s", err, lastPath)
	}
	// Imagen edit refused clearly.
	if _, err := p.generateImage(t.Context(), "imagen-3.0-generate-002", "Turn green", &srcPic); err == nil {
		t.Fatal("expected Imagen edit to be rejected")
	}
}

func TestGeminiTranscription(t *testing.T) {
	audio := []byte("fake-audio-bytes")
	var gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-goog-api-key") != "AIza-test" || r.URL.Path != "/v1beta/models/gemini-2.5-flash:generateContent" {
			w.WriteHeader(401)
			return
		}
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		io.WriteString(w, `{"candidates":[{"content":{"parts":[{"text":"Hello world\u0000"}]}}]}`)
	}))
	defer srv.Close()

	p := newGemini(srv.URL+"/v1beta", "AIza-test", "", 1<<20, nil)
	text, err := p.transcribe(t.Context(), "gemini-2.5-flash", sound{data: audio, format: "webm"})
	if err != nil {
		t.Fatalf("transcribe failed: %v", err)
	}
	if text != "Hello world" {
		t.Fatalf("got %q, want %q", text, "Hello world")
	}
	if !strings.Contains(gotBody, `"mimeType":"audio/webm"`) || !strings.Contains(gotBody, base64.StdEncoding.EncodeToString(audio)) {
		t.Errorf("unexpected transcription payload: %s", gotBody)
	}
}

func TestConnectionsProtocolMigrationAndPersistence(t *testing.T) {
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	// Simulate an older ai_providers table without the protocol column.
	if _, err := store.DB().Exec(`CREATE TABLE ai_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, secret BLOB NOT NULL, created_at INTEGER NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	if err := ensureConnectionsSchema(store.DB()); err != nil {
		t.Fatalf("migration failed: %v", err)
	}
	// Verify column exists and is usable.
	if _, err := store.DB().Exec(`SELECT protocol FROM ai_providers`); err != nil {
		t.Fatalf("protocol column missing after migration: %v", err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-api-key") != "sk-ant-key" {
			w.WriteHeader(401)
			return
		}
		io.WriteString(w, `{"data":[{"id":"claude-sonnet-4-6","type":"model"}],"has_more":false}`)
	}))
	defer srv.Close()

	localHost := hostPortOf(t, srv.URL)
	svc, err := New(Settings{
		MaxCalls:   10,
		MaxOutput:  1 << 20,
		LocalHosts: []string{localHost},
		Secrets:    secrets.Config{StateDir: filepath.Join(t.TempDir(), "state")},
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	svc.OnCheckPassword(mockPassword("pw"))

	rec := httptest.NewRecorder()
	body := `{"name":"claude","url":"` + srv.URL + `","protocol":"anthropic","key":"sk-ant-key","password":"pw"}`
	req := httptest.NewRequest(http.MethodPost, "/api/ai/providers", strings.NewReader(body))
	svc.addProvider(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("addProvider returned %d: %s", rec.Code, rec.Body.String())
	}
	var cfg Config
	if err := json.Unmarshal(rec.Body.Bytes(), &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.Providers) != 1 || cfg.Providers[0].Protocol != ProviderProtocolAnthropic || cfg.Providers[0].ResolvedProtocol != ProviderProtocolAnthropic {
		t.Fatalf("unexpected provider info: %+v", cfg.Providers)
	}

	// Test saved provider uses native Anthropic header.
	testRec := httptest.NewRecorder()
	testReq := httptest.NewRequest(http.MethodPost, "/api/ai/providers/test", strings.NewReader(`{"id":"`+cfg.Providers[0].ID+`"}`))
	svc.testProvider(testRec, testReq)
	var testRes ConnectionTestResult
	if err := json.Unmarshal(testRec.Body.Bytes(), &testRes); err != nil || !testRes.OK || testRes.Count != 1 {
		t.Fatalf("testProvider failed: code=%d res=%+v err=%v", testRec.Code, testRes, err)
	}

	// Ensure deterministic marshal produces identical bytes across repeated calls.
	m1, err := marshalCanonicalJSON(map[string]any{"b": 1, "a": map[string]any{"d": 2, "c": 3}})
	if err != nil {
		t.Fatal(err)
	}
	m2, err := marshalCanonicalJSON(map[string]any{"a": map[string]any{"c": 3, "d": 2}, "b": 1})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(m1, m2) {
		t.Fatalf("non-deterministic JSON: %s vs %s", m1, m2)
	}
	// Verify errors returned by protocol errors never wrap nil unexpectedly.
	if !errors.Is(statusError{code: 429}, statusError{code: 429}) {
		t.Fatal("statusError mismatch")
	}
}

func TestAnthropicAndGeminiMidStreamErrorsAndTruncation(t *testing.T) {
	t.Run("anthropic overloaded_error maps to 529 and max_tokens cuts", func(t *testing.T) {
		var mode atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			if mode.Load() == 0 {
				io.WriteString(w, "event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"busy\"}}\n\n")
				return
			}
			io.WriteString(w, ""+
				"event: message_start\n"+
				`data: {"type":"message_start","message":{"id":"m","role":"assistant","usage":{"input_tokens":5,"output_tokens":0}}}`+"\n\n"+
				"event: content_block_start\n"+
				`data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`+"\n\n"+
				"event: content_block_delta\n"+
				`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"partial"}}`+"\n\n"+
				"event: message_delta\n"+
				`data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":9}}`+"\n\n"+
				"event: message_stop\n"+
				`data: {"type":"message_stop"}`+"\n\n")
		}))
		defer srv.Close()
		p := newAnthropic(srv.URL, "k", "", 1<<20, nil)
		_, err := p.complete(t.Context(), completionRequest{Model: "claude-sonnet-4-6", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
		if !refused(err, 529) {
			t.Fatalf("expected HTTP 529 statusError, got %v", err)
		}
		mode.Store(1)
		out, err := p.complete(t.Context(), completionRequest{Model: "claude-sonnet-4-6", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
		if err != nil || out.Cut != cutText || out.Content != "partial" {
			t.Fatalf("expected cutText partial output, got out=%+v err=%v", out, err)
		}
	})

	t.Run("anthropic model_context_window_exceeded preserves generated text", func(t *testing.T) {
		var calls atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if calls.Add(1) == 1 {
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, ""+
					"event: message_start\n"+
					`data: {"type":"message_start","message":{"id":"m","role":"assistant","usage":{"input_tokens":199000,"output_tokens":0}}}`+"\n\n"+
					"event: content_block_start\n"+
					`data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`+"\n\n"+
					"event: content_block_delta\n"+
					`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Complete useful answer up to the window limit."}}`+"\n\n"+
					"event: message_delta\n"+
					`data: {"type":"message_delta","delta":{"stop_reason":"model_context_window_exceeded"},"usage":{"output_tokens":1000}}`+"\n\n"+
					"event: message_stop\n"+
					`data: {"type":"message_stop"}`+"\n\n")
				return
			}
			// Follow-up continuation cannot fit in the full context window.
			w.WriteHeader(http.StatusBadRequest)
			io.WriteString(w, `{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 200500 tokens > 200000 maximum"}}`)
		}))
		defer srv.Close()

		p := newAnthropic(srv.URL, "k", "", 1<<20, nil)
		out, err := p.complete(t.Context(), completionRequest{Model: "claude-sonnet-4-6", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
		if err != nil || out.Cut != cutText || out.Content != "Complete useful answer up to the window limit." {
			t.Fatalf("expected cutText preserved on model_context_window_exceeded, got out=%+v err=%v", out, err)
		}

		// End-to-end converse with nothing to clear/compact preserves the full partial answer instead of failing.
		calls.Store(0)
		store, err := vault.Open(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		defer store.Close()
		svc, err := New(Settings{MaxCalls: 10, MaxOutput: 1 << 20}, store)
		if err != nil {
			t.Fatal(err)
		}
		defer svc.Close()
		svc.mu.Lock()
		svc.providers["p_a"] = &activeProvider{info: ProviderInfo{ID: "p_a", Name: "ant", Status: ConnectionStatusActive}, url: srv.URL, client: p}
		svc.config.Model = "p_a::claude-sonnet-4-6"
		svc.config.Models = map[string][]string{"p_a::claude-sonnet-4-6": {}}
		svc.mu.Unlock()
		w := &work{
			RunRequest: RunRequest{ID: "r1", Model: "p_a::claude-sonnet-4-6", Prompt: "Summarize"},
			web:        svc.web,
			callsLeft:  5,
			in:         input{Instruction: "Summarize"},
			changes:    changes{staged: stage(store), run: "r1", canvases: map[string]*canvas{}, icons: map[string]vault.Icon{}},
		}
		reply, err := svc.converse(t.Context(), w, func(string) {})
		if err != nil {
			t.Fatalf("expected answer preserved when context window full, got error: %v", err)
		}
		if reply != "Complete useful answer up to the window limit." {
			t.Fatalf("expected full answer preserved (including last word), got %q", reply)
		}
	})

	t.Run("gemini mid-stream 429, MAX_TOKENS, and remote image_url blocked", func(t *testing.T) {
		var mode atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			if mode.Load() == 0 {
				io.WriteString(w, `data: {"error":{"code":429,"message":"quota exceeded"}}`+"\n\n")
				return
			}
			io.WriteString(w, `data: {"candidates":[{"content":{"role":"model","parts":[{"text":"half"}]},"finishReason":"MAX_TOKENS"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":9}}`+"\n\n")
		}))
		defer srv.Close()
		p := newGemini(srv.URL+"/v1beta", "k", "", 1<<20, nil)
		_, err := p.complete(t.Context(), completionRequest{Model: "gemini-2.5-flash", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
		if !refused(err, 429) {
			t.Fatalf("expected HTTP 429 statusError, got %v", err)
		}
		mode.Store(1)
		out, err := p.complete(t.Context(), completionRequest{Model: "gemini-2.5-flash", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
		if err != nil || out.Cut != cutText || out.Content != "half" {
			t.Fatalf("expected cutText half output, got out=%+v err=%v", out, err)
		}
		// Remote http/https image URLs must be rejected by the Gemini converter.
		_, err = p.complete(t.Context(), completionRequest{
			Model: "gemini-2.5-flash",
			Messages: []message{{
				Role:    "user",
				Content: []contentPart{{Type: "image_url", ImageURL: &imageContent{URL: "http://169.254.169.254/latest/meta-data"}}},
			}},
		}, nil)
		if err == nil {
			t.Fatal("expected remote image_url to be rejected")
		}
	})

	t.Run("gemini abnormal finish reasons and models/ prefix", func(t *testing.T) {
		var gotPath string
		cases := []struct {
			name        string
			contentType string
			body        string
		}{
			{
				name:        "SSE malformed function call after remark",
				contentType: "text/event-stream",
				body: "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"I will now update the note\"}]}}]}\n\n" +
					"data: {\"candidates\":[{\"finishReason\":\"MALFORMED_FUNCTION_CALL\"}]}\n\n",
			},
			{
				name:        "SSE malformed response",
				contentType: "text/event-stream",
				body:        "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"partial\"}]},\"finishReason\":\"MALFORMED_RESPONSE\"}]}\n\n",
			},
			{
				name:        "non-stream malformed function call",
				contentType: "application/json",
				body:        `{"candidates":[{"content":{"role":"model","parts":[{"text":"I will now update the note"}]},"finishReason":"MALFORMED_FUNCTION_CALL"}]}`,
			},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					gotPath = r.URL.Path
					w.Header().Set("Content-Type", tc.contentType)
					io.WriteString(w, tc.body)
				}))
				defer srv.Close()
				p := newGemini(srv.URL+"/v1beta", "k", "", 1<<20, nil)
				_, err := p.complete(t.Context(), completionRequest{Model: "models/gemini-2.5-flash", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
				if !errors.Is(err, errIncomplete) {
					t.Fatalf("expected errIncomplete, got %v", err)
				}
				if gotPath != "/v1beta/models/gemini-2.5-flash:streamGenerateContent" {
					t.Fatalf("models/ prefix not stripped from URL path: %q", gotPath)
				}
			})
		}
	})
}

// The usage and the end of an answer can come in chunks of their own.
func TestGeminiChunksWithoutTextOrUsage(t *testing.T) {
	const (
		usage = `{"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":9}}`
		first = `{"candidates":[{"content":{"role":"model","parts":[{"text":"First half, "}]}}]}`
		last  = `{"candidates":[{"content":{"role":"model","parts":[{"text":"second half."}]},"finishReason":"STOP"}]`
		whole = "First half, second half."
		call  = `{"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"id":"fc1","name":"read","args":{}}}]},"finishReason":"STOP"}]}`
	)
	counted := used{Read: 5, Written: 9}
	cases := []struct {
		name   string
		chunks []string
		want   completion
		calls  int
		err    error
	}{
		{"usage before the text", []string{usage, first, last + "}"}, completion{Content: whole, Used: counted}, 0, nil},
		{"usage in the text", []string{first, usage, last + "}"}, completion{Content: whole, Used: counted}, 0, nil},
		{"usage after the end", []string{first, last + "}", usage}, completion{Content: whole, Used: counted}, 0, nil},
		{"no usage", []string{first, last + "}"}, completion{Content: whole}, 0, nil},
		{"a call without usage", []string{call}, completion{}, 1, nil},
		{"cut off, then usage", []string{strings.Replace(first, "}]}}", `}]},"finishReason":"MAX_TOKENS"}`, 1), usage}, completion{Content: "First half, ", Cut: cutText, Used: counted}, 0, nil},
		{"only usage", []string{usage}, completion{}, 0, errIncomplete},
		{"no end", []string{first, usage}, completion{}, 0, errCut},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				for _, chunk := range tc.chunks {
					io.WriteString(w, "data: "+chunk+"\n\n")
				}
			}))
			defer srv.Close()
			p := newGemini(srv.URL+"/v1beta", "k", "", 1<<20, nil)
			out, err := p.complete(t.Context(), completionRequest{Model: "gemini-2.5-flash", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
			if err != tc.err || out.Content != tc.want.Content || out.Cut != tc.want.Cut || out.Used != tc.want.Used || len(out.ToolCalls) != tc.calls {
				t.Errorf("got %+v, %v", out, err)
			}
		})
	}
}

// A run asks hundreds of times and can take hours. All of that shares one context.
func TestNativeRequestsLeaveNothingRunning(t *testing.T) {
	client := &http.Client{Transport: mockTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 400, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("{}")), Request: r}, nil
	})}
	claude, google := newAnthropic("https://api.anthropic.com", "k", "", 1<<20, nil), newGemini("https://generativelanguage.googleapis.com/v1beta", "k", "", 1<<20, nil)
	defer claude.remove()
	defer google.remove()
	claude.client, google.client = client, client
	for name, p := range map[string]provider{"anthropic": claude, "gemini": google} {
		t.Run(name, func(t *testing.T) {
			ctx, stop := context.WithCancel(t.Context())
			defer stop()
			// Warm up one request so persistent connection-pool goroutines are already counted.
			if _, err := p.complete(ctx, completionRequest{Model: "m", Messages: []message{{Role: "user", Content: "hi"}}}, nil); !refused(err, 400) {
				t.Fatal(err)
			}
			before := runtime.NumGoroutine()
			const requests = 20
			for range requests {
				if _, err := p.complete(ctx, completionRequest{Model: "m", Messages: []message{{Role: "user", Content: "hi"}}}, nil); !refused(err, 400) {
					t.Fatal(err)
				}
			}
			runtime.Gosched()
			// Something of an earlier test may still end meanwhile.
			if after := runtime.NumGoroutine(); after > before+requests/2 {
				t.Errorf("%d goroutines wait for the end of the run", after-before)
			}
		})
	}
}

func TestNativeSearchesReportWhatTheyTook(t *testing.T) {
	const page = "https://example.com/a"
	cases := []struct {
		name, body string
		new        func(url string) provider
		want       used
	}{
		{
			"anthropic", `{"content":[{"type":"web_search_tool_result","content":[{"type":"web_search_result","url":"` + page + `","title":"A"}]}],"usage":{"input_tokens":9000,"output_tokens":60,"cache_read_input_tokens":100}}`,
			func(url string) provider { return newAnthropic(url, "k", "", 1<<20, nil) },
			used{Read: 9100, Cached: 100, Written: 60},
		},
		{
			"gemini", `{"candidates":[{"groundingMetadata":{"groundingChunks":[{"web":{"uri":"` + page + `","title":"A"}}]}}],"usageMetadata":{"promptTokenCount":40,"candidatesTokenCount":5,"thoughtsTokenCount":7}}`,
			func(url string) provider { return newGemini(url+"/v1beta", "k", "", 1<<20, nil) },
			used{Read: 40, Written: 12},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, tc.body) }))
			defer srv.Close()
			found, took, err := tc.new(srv.URL).searchWithOptions(t.Context(), ModelChoice{Model: "m"}, "q", 10, "", "")
			if err != nil || len(found) != 1 || found[0].URL != page {
				t.Fatalf("found %+v, %v", found, err)
			}
			if took != tc.want {
				t.Errorf("took %+v, want %+v", took, tc.want)
			}
		})
	}
}

// Claude may search once. When it tries again, an error stands where the results would be.
func TestASearchOfClaudeKeepsItsResultsAfterASecondOne(t *testing.T) {
	const found = `{"type":"web_search_tool_result","content":[{"type":"web_search_result","url":"https://example.com/a","title":"A"}]}`
	failed := func(code string) string {
		return `{"type":"web_search_tool_result","content":{"type":"web_search_tool_result_error","error_code":"` + code + `"}}`
	}
	for _, tc := range []struct {
		blocks string
		want   int
		err    error
	}{
		{found + "," + failed("max_uses_exceeded"), 1, nil},
		{failed("query_too_long"), 0, errSearch},
		{failed("unavailable"), 0, errProvider},
		{`{"type":"text","text":"No search."}`, 0, nil},
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"content":[`+tc.blocks+`]}`) }))
		got, _, err := newAnthropic(srv.URL, "k", "", 1<<20, nil).searchWithOptions(t.Context(), ModelChoice{Model: "m"}, "q", 10, "", "")
		srv.Close()
		if len(got) != tc.want || err != tc.err {
			t.Errorf("%s: %+v, %v", tc.blocks, got, err)
		}
	}
}

func TestRealFolioToolSchemasConvertForAnthropicAndGemini(t *testing.T) {
	all := append(tools.For(tools.NewWebAccess(tools.WebConfig{})), Own...)
	specs := make([]toolSpec, 0, len(all))
	for _, tool := range all {
		schema := tool.Schema(nil)
		if ends(tool) {
			schema = tool.Schema(finalReply)
		}
		raw, err := json.Marshal(schema, json.Deterministic(true))
		if err != nil {
			t.Fatalf("marshal schema for %s: %v", tool.Name, err)
		}
		specs = append(specs, toolSpec{
			Name:        tool.Name,
			Description: tool.Description,
			Parameters:  jsontext.Value(raw),
		})
	}
	req := completionRequest{
		Model:    "claude-sonnet-4-6",
		Messages: []message{{Role: "system", Content: "System"}, {Role: "user", Content: "Hello"}},
		Tools:    specs,
	}
	bctx := schemas.NewBifrostContext(t.Context(), time.Time{})
	aReq, err := toBifrostChatRequest(schemas.Anthropic, req)
	if err != nil {
		t.Fatalf("toBifrostChatRequest(anthropic) failed: %v", err)
	}
	convertedA, err := anthropic.ToAnthropicChatRequest(bctx, aReq)
	if err != nil || len(convertedA.Tools) != len(specs) {
		t.Fatalf("ToAnthropicChatRequest failed: err=%v tools=%d/%d", err, len(convertedA.Tools), len(specs))
	}
	if _, err := marshalCanonicalJSON(convertedA); err != nil {
		t.Fatalf("marshalCanonicalJSON(anthropic) failed: %v", err)
	}

	req.Model = "gemini-2.5-flash"
	gReq, err := toBifrostChatRequest(schemas.Gemini, req)
	if err != nil {
		t.Fatalf("toBifrostChatRequest(gemini) failed: %v", err)
	}
	convertedG, err := gemini.ToGeminiChatCompletionRequestWithImageURLSchemes(bctx, gReq, "data")
	if err != nil || len(convertedG.Tools) == 0 || len(convertedG.Tools[0].FunctionDeclarations) != len(specs) {
		t.Fatalf("ToGeminiChatCompletionRequest failed: err=%v tools=%+v", err, convertedG.Tools)
	}
	if _, err := marshalCanonicalJSON(convertedG); err != nil {
		t.Fatalf("marshalCanonicalJSON(gemini) failed: %v", err)
	}
}
