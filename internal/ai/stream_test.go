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
)

// A spoken answer is the same one in the words of a protocol.
type spoken struct {
	new   func(http.RoundTripper) provider
	start []string // some text
	end   string   // the reason for the end
}

var protocols = map[string]spoken{
	"OpenAI": {
		func(t http.RoundTripper) provider {
			p := newOpenAI("https://provider.example/v1", "k", "", 1<<20, nil)
			p.client.Transport = t
			return p
		},
		[]string{`{"choices":[{"delta":{"content":"Hello"}}]}`},
		`{"choices":[{"delta":{},"finish_reason":"stop"}]}`,
	},
	"Anthropic": {
		func(t http.RoundTripper) provider {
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
		func(t http.RoundTripper) provider {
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

func eachProtocol(t *testing.T, test func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper) (completion, error))) {
	for name, in := range protocols {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				test(t, in, func(ctx context.Context, answer http.RoundTripper) (completion, error) {
					return in.new(answer).complete(ctx, completionRequest{Model: "m", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
				})
			})
		})
	}
}

func TestTheEndOfAnAnswer(t *testing.T) {
	eachProtocol(t, func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper) (completion, error)) {
		whole := append(slices.Clone(in.start), in.end)
		for what, body := range map[string]string{
			"nothing after it":        asEvents(whole...),
			"[DONE]":                  asEvents(append(whole, "[DONE]")...),
			"a broken event after it": asEvents(append(whole, `{"brok`)...),
			"an error after it":       asEvents(append(whole, `{"type":"error","error":{"code":500,"type":"api_error","message":"late"}}`)...),
			"events without data":     "data:\n\n" + asEvents(in.start...) + "event: ping\ndata: \n\n" + asEvents(in.end),
		} {
			out, err := ask(t.Context(), streamed(func(w io.Writer) { io.WriteString(w, body) }))
			if err != nil || out.Content != "Hello" {
				t.Errorf("%s: %q, %v", what, out.Content, err)
			}
		}
		if out, err := ask(t.Context(), streamed(func(w io.Writer) { io.WriteString(w, asEvents(in.start...)) })); err != errCut || !out.begun {
			t.Errorf("without an end: %+v, %v", out, err)
		}
	})
}

// [DONE] is the end only in the protocol of OpenAI. In the others, a proxy also sends it after an
// answer that broke off.
func TestDoneIsNotTheEndEverywhere(t *testing.T) {
	eachProtocol(t, func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper) (completion, error)) {
		_, err := ask(t.Context(), streamed(func(w io.Writer) { io.WriteString(w, asEvents(append(slices.Clone(in.start), "[DONE]")...)) }))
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
	eachProtocol(t, func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper) (completion, error)) {
		began := time.Now()
		out, err := ask(t.Context(), streamed(func(w io.Writer) {
			io.WriteString(w, asEvents(append(slices.Clone(in.start), in.end)...))
			time.Sleep(time.Hour)
		}))
		if took := time.Since(began); err != nil || out.Content != "Hello" || took != countingTime {
			t.Errorf("%q, %v after %v", out.Content, err, took)
		}
		time.Sleep(time.Hour) // until the server is done too
	})
}

func TestHowLongAnAnswerMayTake(t *testing.T) {
	eachProtocol(t, func(t *testing.T, in spoken, ask func(context.Context, http.RoundTripper) (completion, error)) {
		never := mockTransport(func(r *http.Request) (*http.Response, error) {
			<-r.Context().Done()
			return nil, r.Context().Err()
		})
		keepalive := func(w io.Writer) {
			for {
				if _, err := io.WriteString(w, ": still here\n\n"); err != nil {
					return
				}
				time.Sleep(time.Minute)
			}
		}
		for _, tc := range []struct {
			name   string
			answer http.RoundTripper
			took   time.Duration
			begun  bool
		}{
			{"no answer at all", never, usualPatience.silence, false},
			{"silence after some text", streamed(func(w io.Writer) {
				time.Sleep(10 * time.Minute)
				io.WriteString(w, asEvents(in.start...))
				time.Sleep(time.Hour)
			}), 10*time.Minute + usualPatience.silence, true},
			{"only signs that it is there", streamed(keepalive), usualPatience.wordless, false},
			{"only such signs after some text", streamed(func(w io.Writer) {
				time.Sleep(10 * time.Minute)
				io.WriteString(w, asEvents(in.start...))
				keepalive(w)
			}), 10*time.Minute + usualPatience.wordless, true},
		} {
			began := time.Now()
			out, err := ask(t.Context(), tc.answer)
			if took := time.Since(began); err != errTimeout || took != tc.took || out.begun != tc.begun {
				t.Errorf("%s: %v after %v, begun: %v", tc.name, err, took, out.begun)
			}
		}
		// Who stops it doesn't hear that it took too long.
		ctx, stop := context.WithTimeout(t.Context(), time.Minute)
		defer stop()
		if _, err := ask(ctx, never); err == nil || errors.Is(err, errTimeout) {
			t.Errorf("stopped: %v", err)
		}
		time.Sleep(2 * time.Hour) // until the servers are done too
	})
}

// The library puts the signature of Gemini's thoughts into the ID of a call, and it can be long.
func TestAWholeAnswerWithALongSignature(t *testing.T) {
	signature := strings.Repeat("abcd", 200)
	p := newGemini("https://provider.example/v1beta", "k", "", 1<<20, nil)
	out, err := p.readStream(strings.NewReader(`{"candidates":[{"content":{"role":"model","parts":[
		{"functionCall":{"id":"fc1","name":"read","args":{"id":1}},"thoughtSignature":"`+signature+`"}]},"finishReason":"STOP"}]}`),
		"application/json", listener{}, nil)
	if err != nil || len(out.ToolCalls) != 1 || out.ToolCalls[0].ID != "fc1" {
		t.Fatalf("%+v, %v", out.ToolCalls, err)
	}
	if len(out.Details) != 1 || !strings.Contains(string(out.Details[0].Rest["signature"]), signature) {
		t.Errorf("the signature is gone: %+v", out.Details)
	}
}
