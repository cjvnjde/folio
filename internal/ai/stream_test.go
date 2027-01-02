package ai

import (
	"context"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
)

// A spoken answer is the same one in the words of a protocol.
type spoken struct {
	new   func(http.RoundTripper) *bifrostProvider
	start []string // some text
	end   string   // the reason for the end
}

var protocols = map[string]spoken{
	"OpenAI": {
		func(t http.RoundTripper) *bifrostProvider {
			p := newOpenAI("https://provider.example/v1", "k", "", 1<<20, nil)
			p.client.Transport = t
			return p
		},
		[]string{`{"choices":[{"delta":{"content":"Hello"}}]}`},
		`{"choices":[{"delta":{},"finish_reason":"stop"}]}`,
	},
	"Anthropic": {
		func(t http.RoundTripper) *bifrostProvider {
			p := newAnthropic("https://provider.example", "k", "", 1<<20, nil)
			p.client.Transport = t
			return p
		},
		[]string{
			`{"type":"message_start","message":{"id":"m","role":"assistant"}}`,
			`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
			`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}`,
		},
		`{"type":"message_delta","delta":{"stop_reason":"end_turn"}}`,
	},
	"Gemini": {
		func(t http.RoundTripper) *bifrostProvider {
			p := newGemini("https://provider.example/v1beta", "k", "", 1<<20, nil)
			p.client.Transport = t
			return p
		},
		[]string{`{"candidates":[{"content":{"role":"model","parts":[{"text":"Hello"}]}}]}`},
		`{"candidates":[{"finishReason":"STOP"}]}`,
	},
}

func asEvents(data ...string) string {
	return "data: " + strings.Join(data, "\n\ndata: ") + "\n\n"
}

// streamed answers each request with what write sends, for as long as somebody listens.
func streamed(write func(io.Writer)) http.RoundTripper {
	return mockTransport(func(r *http.Request) (*http.Response, error) {
		body, answer := io.Pipe()
		context.AfterFunc(r.Context(), func() { body.CloseWithError(r.Context().Err()) })
		go func() {
			write(answer)
			answer.Close()
		}()
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: body, Request: r}, nil
	})
}

func eachProtocol(t *testing.T, test func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper, func(*bifrostProvider)) (completion, error))) {
	for name, in := range protocols {
		t.Run(name, func(t *testing.T) {
			test(t, in, func(ctx context.Context, answer http.RoundTripper, cfg func(*bifrostProvider)) (completion, error) {
				p := in.new(answer)
				defer p.remove()
				if cfg != nil {
					cfg(p)
				}
				return p.complete(ctx, completionRequest{Model: "m", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
			})
		})
	}
}

func TestTheEndOfAnAnswer(t *testing.T) {
	eachProtocol(t, func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper, func(*bifrostProvider)) (completion, error)) {
		whole := append(slices.Clone(in.start), in.end)
		for what, body := range map[string]string{
			"nothing after it":        asEvents(whole...),
			"[DONE]":                  asEvents(append(whole, "[DONE]")...),
			"a broken event after it": asEvents(append(whole, `{"brok`)...),
			"an error after it":       asEvents(append(whole, `{"type":"error","error":{"code":500,"type":"api_error","message":"late"}}`)...),
			"events without data":     "data:\n\n" + asEvents(in.start...) + "event: ping\ndata: \n\n" + asEvents(in.end),
		} {
			out, err := ask(t.Context(), streamed(func(w io.Writer) { io.WriteString(w, body) }), nil)
			if err != nil || out.Content != "Hello" {
				t.Errorf("%s: %q, %v", what, out.Content, err)
			}
		}
		if out, err := ask(t.Context(), streamed(func(w io.Writer) { io.WriteString(w, asEvents(in.start...)) }), nil); err != errCut || !out.begun {
			t.Errorf("without an end: %+v, %v", out, err)
		}
	})
}

// [DONE] is the end only in the protocol of OpenAI. In the others, a proxy also sends it after an
// answer that broke off.
func TestDoneIsNotTheEndEverywhere(t *testing.T) {
	eachProtocol(t, func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper, func(*bifrostProvider)) (completion, error)) {
		_, err := ask(t.Context(), streamed(func(w io.Writer) { io.WriteString(w, asEvents(append(slices.Clone(in.start), "[DONE]")...)) }), nil)
		if t.Name() == "TestDoneIsNotTheEndEverywhere/OpenAI" {
			if err != nil {
				t.Error(err)
			}
		} else if err != errCut {
			t.Error(err)
		}
	})
}

// Some servers leave the connection open after an answer.
func TestAnAnswerDoesNotWaitForTheEndOfTheConnection(t *testing.T) {
	eachProtocol(t, func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper, func(*bifrostProvider)) (completion, error)) {
		done := make(chan struct{})
		t.Cleanup(func() { close(done) })
		began := time.Now()
		out, err := ask(t.Context(), streamed(func(w io.Writer) {
			io.WriteString(w, asEvents(append(slices.Clone(in.start), in.end)...))
			<-done
		}), func(p *bifrostProvider) { p.countWait = 30 * time.Millisecond })
		if took := time.Since(began); err != nil || out.Content != "Hello" || took > 2*time.Second {
			t.Errorf("%q, %v after %v", out.Content, err, took)
		}
	})
}

// Verify real silence and keepalive-only (wordless) timeouts end-to-end through Bifrost.
func TestHowLongAnAnswerMayTake(t *testing.T) {
	eachProtocol(t, func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper, func(*bifrostProvider)) (completion, error)) {
		shortPatience := func(p *bifrostProvider) {
			p.silence = 60 * time.Millisecond
			p.wordless = 160 * time.Millisecond
		}
		never := mockTransport(func(r *http.Request) (*http.Response, error) {
			<-r.Context().Done()
			return nil, r.Context().Err()
		})
		keepalive := func(w io.Writer) {
			for {
				if _, err := io.WriteString(w, ": still here\n\n"); err != nil {
					return
				}
				time.Sleep(15 * time.Millisecond)
			}
		}
		for _, tc := range []struct {
			name   string
			answer http.RoundTripper
			begun  bool
		}{
			{"no answer at all", never, false},
			{"silence after some text", streamed(func(w io.Writer) {
				time.Sleep(20 * time.Millisecond)
				io.WriteString(w, asEvents(in.start...))
				time.Sleep(time.Second)
			}), true},
			{"only signs that it is there", streamed(keepalive), false},
			{"only such signs after some text", streamed(func(w io.Writer) {
				time.Sleep(20 * time.Millisecond)
				io.WriteString(w, asEvents(in.start...))
				keepalive(w)
			}), true},
		} {
			out, err := ask(t.Context(), tc.answer, shortPatience)
			if err != errTimeout || out.begun != tc.begun {
				t.Errorf("%s: %v, begun: %v", tc.name, err, out.begun)
			}
		}
		// Who stops it doesn't hear that it took too long.
		ctx, stop := context.WithTimeout(t.Context(), 20*time.Millisecond)
		defer stop()
		if _, err := ask(ctx, never, shortPatience); err == nil || errors.Is(err, errTimeout) {
			t.Errorf("stopped: %v", err)
		}
	})
}

// Verify exact production silence (15m), wordless (1h), and countingTime (3s) durations under synctest.
func TestStreamWatchdogExactDurations(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		textChunk := func(s string) *schemas.BifrostStreamChunk {
			return &schemas.BifrostStreamChunk{
				BifrostChatResponse: &schemas.BifrostChatResponse{
					Choices: []schemas.BifrostResponseChoice{{
						ChatStreamResponseChoice: &schemas.ChatStreamResponseChoice{
							Delta: &schemas.ChatStreamResponseChoiceDelta{Content: &s},
						},
					}},
				},
			}
		}
		endChunk := func() *schemas.BifrostStreamChunk {
			stop := "stop"
			return &schemas.BifrostStreamChunk{
				BifrostChatResponse: &schemas.BifrostChatResponse{
					Choices: []schemas.BifrostResponseChoice{{
						FinishReason:             &stop,
						ChatStreamResponseChoice: &schemas.ChatStreamResponseChoice{Delta: &schemas.ChatStreamResponseChoiceDelta{}},
					}},
				},
			}
		}

		run := func(feed func(ctx context.Context, ch chan<- *schemas.BifrostStreamChunk, activity func())) (completion, time.Duration, error) {
			began := time.Now()
			ctx, stop := context.WithCancelCause(t.Context())
			defer stop(nil)
			silent := time.AfterFunc(usualPatience.silence, func() { stop(errTimeout) })
			defer silent.Stop()
			wordless := time.AfterFunc(usualPatience.wordless, func() { stop(errTimeout) })
			defer wordless.Stop()

			ch := make(chan *schemas.BifrostStreamChunk, 4)
			go func() {
				defer close(ch)
				feed(ctx, ch, func() { silent.Reset(usualPatience.silence) })
			}()
			out, err := consumeBifrostStream(ctx, stop, ch, streamWatchdogs{
				maxOutput:   1 << 20,
				wordless:    wordless,
				wordlessDur: usualPatience.wordless,
				countWait:   countingTime,
				protocol:    ProviderProtocolOpenAI,
			})
			return out, time.Since(began), err
		}

		// 1. Silence after text expires after exact 15m.
		out, took, err := run(func(ctx context.Context, ch chan<- *schemas.BifrostStreamChunk, activity func()) {
			time.Sleep(10 * time.Minute)
			activity()
			ch <- textChunk("Hello")
			<-ctx.Done()
		})
		if err != errTimeout || !out.begun || took != 10*time.Minute+usualPatience.silence {
			t.Errorf("silence after text: err=%v begun=%v took=%v", err, out.begun, took)
		}

		// 2. Keepalive-only activity resets silence but still hits 1h wordless timeout.
		out, took, err = run(func(ctx context.Context, ch chan<- *schemas.BifrostStreamChunk, activity func()) {
			for {
				activity()
				select {
				case <-ctx.Done():
					return
				case <-time.After(time.Minute):
				}
			}
		})
		if err != errTimeout || out.begun || took != usualPatience.wordless {
			t.Errorf("keepalive only: err=%v begun=%v took=%v", err, out.begun, took)
		}

		// 3. Stalled trailing usage closes cleanly after countingTime (3s).
		out, took, err = run(func(ctx context.Context, ch chan<- *schemas.BifrostStreamChunk, activity func()) {
			ch <- textChunk("Hello")
			ch <- endChunk()
			<-ctx.Done()
		})
		if err != nil || out.Content != "Hello" || took != countingTime {
			t.Errorf("trailing usage wait: out=%+v err=%v took=%v", out, err, took)
		}

		// 4. Slow multi-minute answer (4 x 2m = 8m) stays alive because each chunk resets silence.
		out, took, err = run(func(ctx context.Context, ch chan<- *schemas.BifrostStreamChunk, activity func()) {
			for range 4 {
				time.Sleep(2 * time.Minute)
				activity()
				ch <- textChunk("a")
			}
			ch <- endChunk()
		})
		if err != nil || out.Content != "aaaa" || took != 8*time.Minute {
			t.Errorf("long slow answer: out=%+v err=%v took=%v", out, err, took)
		}
	})
}

// The library puts the signature of Gemini's thoughts into the ID of a call, and it can be long.
func TestAWholeAnswerWithALongSignature(t *testing.T) {
	signature := strings.Repeat("abcd", 200)
	p := newGemini("https://provider.example/v1beta", "k", "", 1<<20, nil)
	defer p.remove()
	out, err := p.readStream(nil, strings.NewReader(`{"candidates":[{"content":{"role":"model","parts":[
		{"functionCall":{"id":"fc1","name":"read","args":{"id":1}},"thoughtSignature":"`+signature+`"}]},"finishReason":"STOP"}]}`),
		"application/json", listener{}, nil)
	if err != nil || len(out.ToolCalls) != 1 || out.ToolCalls[0].ID != "fc1" {
		t.Fatalf("%+v, %v", out.ToolCalls, err)
	}
	if len(out.Details) != 1 || !strings.Contains(string(out.Details[0].Rest["signature"]), signature) {
		t.Errorf("the signature is gone: %+v", out.Details)
	}
}
