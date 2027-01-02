package ai

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestToolArgumentsBoundedAndComplete(t *testing.T) {
	chunk := `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","type":"function","function":{"name":"apply_edits","arguments":"{}"}}]}}]}` + "\n\n"
	p := newOpenAI("https://provider.example/v1", "k", "", 512, nil)
	t.Cleanup(p.remove)
	if _, err := p.readCompletion(strings.NewReader(chunk), "text/event-stream", listener{}, func() {}, func() {}); err != errCut {
		t.Errorf("accepted an interrupted call: %v", err)
	}
	p.maxOutput = 1
	if _, err := p.readCompletion(strings.NewReader(chunk+"data: [DONE]\n"), "text/event-stream", listener{}, func() {}, func() {}); err != errBudget {
		t.Errorf("did not charge tool output: %v", err)
	}
}

// Who asks again pays for the same long answer again, so it is no lost connection.
func TestAnEndlessAnswerIsNotALostConnection(t *testing.T) {
	sign := strings.Repeat(": still thinking\n", 4096)
	endless := func() io.Reader {
		return readerFunc(func(b []byte) (int, error) { return copy(b, sign), nil })
	}
	oa := newOpenAI("https://provider.example/v1", "k", "", 512, nil)
	an := newAnthropic("https://provider.example", "k", "", 512, nil)
	gm := newGemini("https://provider.example/v1beta", "k", "", 512, nil)
	t.Cleanup(func() { oa.remove(); an.remove(); gm.remove() })
	for name, read := range map[string]func(io.Reader) (completion, error){
		"OpenAI": func(r io.Reader) (completion, error) {
			return oa.readCompletion(r, "text/event-stream", listener{}, func() {}, func() {})
		},
		"Anthropic": func(r io.Reader) (completion, error) {
			return an.readStream(nil, r, "text/event-stream", listener{}, func() {})
		},
		"Gemini": func(r io.Reader) (completion, error) {
			return gm.readStream(nil, r, "text/event-stream", listener{}, func() {})
		},
	} {
		if _, err := read(endless()); err != errBudget {
			t.Errorf("%s: %v", name, err)
		}
		if _, err := read(io.LimitReader(endless(), 1<<20)); err != errCut {
			t.Errorf("%s after a lost connection: %v", name, err)
		}
	}
}

func TestManyNotesInOneStep(t *testing.T) {
	p := newOpenAI("https://provider.example/v1", "k", "", 64<<10, nil)
	t.Cleanup(p.remove)
	calls := func(n int) (completion, error) {
		var b strings.Builder
		for i := range n {
			fmt.Fprintf(&b, `data: {"choices":[{"delta":{"tool_calls":[{"index":%d,"id":"call-%d","type":"function","function":{"name":"read","arguments":"{}"}}]}}]}`+"\n\n", i, i)
		}
		b.WriteString(`data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}` + "\n\n")
		return p.readCompletion(strings.NewReader(b.String()), "text/event-stream", listener{}, func() {}, func() {})
	}
	if out, err := calls(20); err != nil || len(out.ToolCalls) != 20 || out.ToolCalls[19].ID != "call-19" {
		t.Errorf("got %d calls, %v", len(out.ToolCalls), err)
	}
	if _, err := calls(1000); err != errIncomplete {
		t.Errorf("accepted an answer without an end: %v", err)
	}
}

func TestCompletionFromDifferentProviders(t *testing.T) {
	const end = `{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}`
	p := newOpenAI("https://provider.example/v1", "k", "", 4096, nil)
	t.Cleanup(p.remove)
	for _, tc := range []struct {
		name   string
		chunks []string
		want   string
	}{
		{"interleaved calls", []string{
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"read_note","arguments":"{\"pa"}},{"index":1,"id":"b","type":"function","function":{"name":"list_tags","arguments":""}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"{}"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\":1}"}}]}}]}`, end,
		}, `a read_note {"path":1}, b list_tags {}`},
		{"the same index for every call", []string{
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"list_tags","arguments":"{}"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"b","type":"function","function":{"name":"read_note","arguments":"{\"path\":"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]}}]}`, end,
		}, `a list_tags {}, b read_note {"path":1}`},
		{"ID and name in every fragment", []string{
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"list_tags","arguments":"{"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"list_tags","arguments":"}"}}]}}]}`, end,
		}, `a list_tags {}`},
		{"the whole text again at the end", []string{
			`{"choices":[{"delta":{"content":"Hel"},"message":{"content":"Hel"}}]}`,
			`{"choices":[{"delta":{"content":"lo"},"message":{"content":"Hello"}}]}`,
			`{"choices":[{"delta":{"content":""},"message":{"content":"Hello"},"finish_reason":"stop"}]}`,
		}, `Hello`},
		{"one chunk with the whole message", []string{
			`{"choices":[{"message":{"content":"Hello"},"finish_reason":"stop"}]}`,
		}, `Hello`},
	} {
		var streamed strings.Builder
		out, err := p.readCompletion(strings.NewReader("data: "+strings.Join(tc.chunks, "\n\ndata: ")+"\n\n"), "text/event-stream", listener{text: func(s string) { streamed.WriteString(s) }}, func() {}, func() {})
		got := []string{}
		for _, call := range out.ToolCalls {
			got = append(got, call.ID+" "+call.Function.Name+" "+call.Function.Arguments)
		}
		if out.Content != "" {
			got = append(got, out.Content)
		}
		if err != nil || strings.Join(got, ", ") != tc.want || streamed.String() != out.Content {
			t.Errorf("%s: %q %v", tc.name, got, err)
		}
	}
}

func TestReasoningReturnsWithToolResults(t *testing.T) {
	_, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []map[string]any `json:"messages"`
		}
		if err := json.UnmarshalRead(r.Body, &request); err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(request.Messages) == 2 {
			io.WriteString(w, `data: {"choices":[{"delta":{"reasoning_content":"Look ","reasoning_details":[{"type":"reasoning.text","index":0,"text":"Look ","format":"x"}]}}]}

data: {"choices":[{"delta":{"reasoning_content":"it up","reasoning_details":[{"type":"reasoning.text","index":0,"text":"it up"}]}}]}

data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","index":0,"signature":"abc"},{"type":"reasoning.encrypted","index":1,"data":"one"},{"type":"reasoning.encrypted","index":1,"data":"two"}]}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"list_tags","arguments":"{}"},"extra_content":{"google":{"thought_signature":"def"}}}]},"finish_reason":"tool_calls"}]}

`)
			return
		}
		var want map[string]any
		if err := json.Unmarshal([]byte(`{
			"role":"assistant",
			"reasoning_content":"Look it up",
			"reasoning_details":[
				{"type":"reasoning.text","index":0,"text":"Look it up","format":"x","signature":"abc"},
				{"type":"reasoning.encrypted","index":1,"data":"one"},
				{"type":"reasoning.encrypted","index":1,"data":"two"}],
			"tool_calls":[{"id":"a","type":"function","function":{"name":"list_tags","arguments":"{}"},"extra_content":{"google":{"thought_signature":"def"}}}]
		}`), &want); err != nil {
			t.Error(err)
		}
		if !reflect.DeepEqual(request.Messages[2], want) {
			t.Errorf("sent back %v", request.Messages[2])
		}
		sendChunks(w, "done")
	})
	if stream, e := runEvents(t, mux, snapshot("thinking", "one two")); e.Error != "" || stream != "done" {
		t.Fatalf("%q %+v", stream, e)
	}
}

func TestLongAnswerIsNotCutOff(t *testing.T) {
	p := newProvider(settingsFor("https://provider.example"))
	defer p.remove()
	if p.client.Timeout != 0 {
		t.Fatalf("http client must not impose a total streaming timeout, got %v", p.client.Timeout)
	}
	p.silence = 60 * time.Millisecond
	p.wordless = time.Second
	body, answer := io.Pipe()
	p.client.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		context.AfterFunc(r.Context(), func() { body.CloseWithError(r.Context().Err()) })
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: body, Request: r}, nil
	})
	go func() {
		defer answer.Close()
		for range 4 {
			time.Sleep(25 * time.Millisecond)
			io.WriteString(answer, `data: {"choices":[{"delta":{"content":"a"}}]}`+"\n\n")
		}
		io.WriteString(answer, "data: [DONE]\n\n")
	}()
	if out, err := p.complete(t.Context(), completionRequest{Model: "m", Messages: []message{{Role: "user", Content: "hi"}}}, nil); err != nil || out.Content != "aaaa" {
		t.Errorf("%q, %v", out.Content, err)
	}
}

func TestPromptCachingHeadersAcrossProviders(t *testing.T) {
	okResponse := func(r *http.Request) *http.Response {
		return &http.Response{
			StatusCode: 200,
			Header:     http.Header{"Content-Type": {"text/event-stream"}},
			Body:       io.NopCloser(strings.NewReader("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")),
			Request:    r,
		}
	}
	capture := func(baseURL string, req completionRequest) map[string]any {
		t.Helper()
		if len(req.Messages) == 0 {
			req.Messages = []message{{Role: "user", Content: "hi"}}
		}
		p := newOpenAI(baseURL, "key", "", 4096, nil)
		defer p.remove()
		var got map[string]any
		p.client.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			if err := json.UnmarshalRead(r.Body, &got); err != nil {
				t.Fatal(err)
			}
			return okResponse(r), nil
		})
		if _, err := p.complete(t.Context(), req, nil); err != nil {
			t.Fatalf("%s (%s): %v", baseURL, req.Model, err)
		}
		return got
	}

	// OpenRouter uses session_id (never prompt_cache_key) and cache_control for Claude.
	orClaude := capture("https://openrouter.ai/api/v1", completionRequest{Model: "anthropic/claude-sonnet-4.6", chat: "chat-1"})
	if orClaude["session_id"] != "chat-1" || orClaude["prompt_cache_key"] != nil {
		t.Errorf("openrouter claude routing fields: %v", orClaude)
	}
	if cc, _ := orClaude["cache_control"].(map[string]any); cc["type"] != "ephemeral" {
		t.Errorf("openrouter claude cache_control: %v", orClaude["cache_control"])
	}
	orGPT := capture("https://openrouter.ai/api/v1", completionRequest{Model: "openai/gpt-5", chat: "chat-1"})
	if orGPT["session_id"] != "chat-1" || orGPT["cache_control"] != nil || orGPT["prompt_cache_key"] != nil {
		t.Errorf("openrouter gpt fields: %v", orGPT)
	}

	// Direct OpenAI gets prompt_cache_key (hashed if > 64 bytes), no session_id or cache_control.
	oai := capture("https://api.openai.com/v1", completionRequest{Model: "gpt-5", chat: "chat-42"})
	if oai["prompt_cache_key"] != "chat-42" || oai["session_id"] != nil || oai["cache_control"] != nil {
		t.Errorf("direct openai fields: %v", oai)
	}
	longChatID := strings.Repeat("a", 80)
	oaiLong := capture("https://api.openai.com/v1", completionRequest{Model: "gpt-5", chat: longChatID})
	key, _ := oaiLong["prompt_cache_key"].(string)
	if len(key) != 64 || key == longChatID {
		t.Errorf("long prompt_cache_key was not hashed to 64 chars: %q (len %d)", key, len(key))
	}
	oaiNoChat := capture("https://api.openai.com/v1", completionRequest{Model: "gpt-5"})
	if oaiNoChat["prompt_cache_key"] != nil {
		t.Errorf("one-shot request sent prompt_cache_key: %v", oaiNoChat["prompt_cache_key"])
	}

	// Local proxy serving Claude gets both prompt_cache_key and cache_control (case-insensitive).
	proxyClaude := capture("http://127.0.0.1:4000/v1", completionRequest{Model: "work/Claude-Opus-4-6", chat: "chat-9"})
	if proxyClaude["prompt_cache_key"] != "chat-9" || proxyClaude["session_id"] != nil {
		t.Errorf("proxy claude routing fields: %v", proxyClaude)
	}
	if cc, _ := proxyClaude["cache_control"].(map[string]any); cc["type"] != "ephemeral" {
		t.Errorf("proxy claude cache_control: %v", proxyClaude["cache_control"])
	}
}

func TestPromptCachingFallbackOnStrictServers(t *testing.T) {
	okResponse := func(r *http.Request) *http.Response {
		return &http.Response{
			StatusCode: 200,
			Header:     http.Header{"Content-Type": {"text/event-stream"}},
			Body:       io.NopCloser(strings.NewReader("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")),
			Request:    r,
		}
	}
	failResponse := func(r *http.Request, code int, body string) *http.Response {
		return &http.Response{
			StatusCode: code,
			Header:     http.Header{"Content-Type": {"application/json"}},
			Body:       io.NopCloser(strings.NewReader(body)),
			Request:    r,
		}
	}

	hi := []message{{Role: "user", Content: "hi"}}

	t.Run("strips named prompt_cache_key and remembers per model", func(t *testing.T) {
		p := newOpenAI("http://127.0.0.1:4000/v1", "key", "", 4096, nil)
		defer p.remove()
		var seen []map[string]any
		p.client.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			var body map[string]any
			if err := json.UnmarshalRead(r.Body, &body); err != nil {
				t.Fatal(err)
			}
			seen = append(seen, body)
			if body["model"] == "claude-sonnet" && body["prompt_cache_key"] != nil {
				return failResponse(r, 400, `{"error":{"message":"Unknown parameter: 'prompt_cache_key'"}}`), nil
			}
			return okResponse(r), nil
		})
		if _, err := p.complete(t.Context(), completionRequest{Model: "claude-sonnet", chat: "c1", Messages: hi}, nil); err != nil {
			t.Fatal(err)
		}
		if len(seen) != 2 || seen[1]["prompt_cache_key"] != nil || seen[1]["cache_control"] == nil {
			t.Fatalf("expected retry without prompt_cache_key keeping cache_control: %v", seen)
		}
		// Second call for same model skips prompt_cache_key directly without a 400 roundtrip.
		if _, err := p.complete(t.Context(), completionRequest{Model: "claude-sonnet", chat: "c1", Messages: hi}, nil); err != nil {
			t.Fatal(err)
		}
		if len(seen) != 3 || seen[2]["prompt_cache_key"] != nil {
			t.Fatalf("did not remember prompt_cache_key fallback: %v", seen)
		}
		// Another model on the same proxy still receives prompt_cache_key.
		if _, err := p.complete(t.Context(), completionRequest{Model: "gpt-5", chat: "c1", Messages: hi}, nil); err != nil {
			t.Fatal(err)
		}
		if len(seen) != 4 || seen[3]["prompt_cache_key"] != "c1" {
			t.Fatalf("other model on same proxy lost prompt_cache_key: %v", seen[3])
		}
	})

	t.Run("strips named cache_control and stream_options in sequence", func(t *testing.T) {
		p := newOpenAI("http://127.0.0.1:4000/v1", "key", "", 4096, nil)
		defer p.remove()
		attempts := 0
		p.client.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			attempts++
			var body map[string]any
			if err := json.UnmarshalRead(r.Body, &body); err != nil {
				t.Fatal(err)
			}
			if body["cache_control"] != nil {
				return failResponse(r, 400, `{"error":"cache_control is not supported"}`), nil
			}
			if body["stream_options"] != nil {
				return failResponse(r, 400, `{"error":"stream_options is not supported"}`), nil
			}
			if body["prompt_cache_key"] != "c2" {
				t.Errorf("lost prompt_cache_key: %v", body)
			}
			return okResponse(r), nil
		})
		if _, err := p.complete(t.Context(), completionRequest{Model: "claude-haiku", chat: "c2", Messages: hi}, nil); err != nil {
			t.Fatal(err)
		}
		if attempts != 3 {
			t.Fatalf("expected 3 attempts, got %d", attempts)
		}
		// Next call should succeed on the first try.
		if _, err := p.complete(t.Context(), completionRequest{Model: "claude-haiku", chat: "c2", Messages: hi}, nil); err != nil {
			t.Fatal(err)
		}
		if attempts != 4 {
			t.Fatalf("expected cached fallback on 4th call, got %d attempts", attempts)
		}
	})

	t.Run("strips unknown fields on generic 422 and remembers only on success", func(t *testing.T) {
		p := newOpenAI("http://127.0.0.1:4000/v1", "key", "", 4096, nil)
		defer p.remove()
		attempts := 0
		p.client.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			attempts++
			var body map[string]any
			if err := json.UnmarshalRead(r.Body, &body); err != nil {
				t.Fatal(err)
			}
			if body["prompt_cache_key"] != nil || body["cache_control"] != nil {
				return failResponse(r, 422, `{"detail":"Extra inputs are not permitted"}`), nil
			}
			return okResponse(r), nil
		})
		if _, err := p.complete(t.Context(), completionRequest{Model: "claude-sonnet", chat: "c3", Messages: hi}, nil); err != nil {
			t.Fatal(err)
		}
		if attempts != 3 {
			t.Fatalf("expected 3 attempts (strip key, strip cache, succeed), got %d", attempts)
		}
		if _, err := p.complete(t.Context(), completionRequest{Model: "claude-sonnet", chat: "c3", Messages: hi}, nil); err != nil {
			t.Fatal(err)
		}
		if attempts != 4 {
			t.Fatalf("expected remembered fallback on 4th call, got %d", attempts)
		}
	})

	t.Run("does not disable caching when unrelated generic 400 still fails", func(t *testing.T) {
		p := newOpenAI("http://127.0.0.1:4000/v1", "key", "", 4096, nil)
		defer p.remove()
		p.client.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			return failResponse(r, 400, `{"error":"Unknown parameter: something_else"}`), nil
		})
		_, err := p.complete(t.Context(), completionRequest{Model: "gpt-5", chat: "c4", Messages: hi}, nil)
		if !refused(err, 400) {
			t.Fatalf("expected HTTP 400 statusError, got %v", err)
		}
		if _, disabled := p.uncacheKey.Load("gpt-5"); disabled {
			t.Error("disabled prompt_cache_key even though stripping it did not fix the 400")
		}
	})
}

func TestTallyUsageAcrossProviders(t *testing.T) {
	for name, tc := range map[string]struct {
		raw  string
		want used
	}{
		"openai": {
			`{"prompt_tokens":12000,"completion_tokens":400,"prompt_tokens_details":{"cached_tokens":9600}}`,
			used{Read: 12000, Cached: 9600, Written: 400},
		},
		"openrouter": {
			`{"prompt_tokens":12000,"completion_tokens":400,"cost":0.015,"prompt_tokens_details":{"cached_tokens":8000,"cache_write_tokens":1500}}`,
			used{Read: 12000, Cached: 8000, Kept: 1500, Written: 400, Cost: 0.015, Billed: true},
		},
		"litellm normalized": {
			`{"prompt_tokens":10000,"completion_tokens":300,"prompt_tokens_details":{"cached_tokens":7000,"cache_creation_tokens":1000},"cache_read_input_tokens":7000,"cache_creation_input_tokens":1000}`,
			used{Read: 10000, Cached: 7000, Kept: 1000, Written: 300},
		},
		"anthropic split prompt_tokens": {
			`{"prompt_tokens":120,"completion_tokens":300,"cache_read_input_tokens":8000,"cache_creation_input_tokens":500}`,
			used{Read: 8620, Cached: 8000, Kept: 500, Written: 300},
		},
		"anthropic native keys": {
			`{"input_tokens":120,"output_tokens":300,"cache_read_input_tokens":8000,"cache_creation_input_tokens":500}`,
			used{Read: 8620, Cached: 8000, Kept: 500, Written: 300},
		},
		"deepseek": {
			`{"prompt_tokens":5000,"completion_tokens":200,"prompt_cache_hit_tokens":4200,"prompt_cache_miss_tokens":800}`,
			used{Read: 5000, Cached: 4200, Written: 200},
		},
		"gemini cached_content_token_count": {
			`{"prompt_tokens":6000,"completion_tokens":250,"cached_content_token_count":4800}`,
			used{Read: 6000, Cached: 4800, Written: 250},
		},
		"clamped bogus cached_tokens": {
			`{"prompt_tokens":100,"completion_tokens":10,"prompt_tokens_details":{"cached_tokens":500}}`,
			used{Read: 100, Cached: 100, Written: 10},
		},
	} {
		if got := tally([]byte(tc.raw)); got != tc.want {
			t.Errorf("%s: tally = %+v, want %+v", name, got, tc.want)
		}
	}
}

func TestProvidersSayThatARequestIsTooLong(t *testing.T) {
	for _, reason := range []string{
		`{"error":{"code":"context_length_exceeded","message":"Too many tokens"}}`,
		`{"error":{"message":"This endpoint's maximum context length is 128000 tokens."}}`,
		`{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 200500 tokens > 200000 maximum"}}`,
		"{\"type\":\"error\",\"error\":{\"message\":\"input length and `max_tokens` exceed context limit: 188240 + 64000 > 200000\"}}",
		`{"error":{"code":400,"message":"The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).","status":"INVALID_ARGUMENT"}}`,
	} {
		if !tooLong([]byte(reason)) {
			t.Errorf("not recognized: %s", reason)
		}
	}
	for _, reason := range []string{
		`{"error":{"message":"max_tokens is larger than the maximum number of output tokens allowed"}}`,
		`{"error":{"code":429,"message":"Quota exceeded for metric 'input token count' and limit 'input token count per minute'."}}`,
	} {
		if tooLong([]byte(reason)) {
			t.Errorf("a shorter chat doesn't help: %s", reason)
		}
	}
}
