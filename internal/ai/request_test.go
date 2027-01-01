package ai

import (
	"context"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

// answering gives each request the same answer, and keeps the bodies of the requests.
type answering struct {
	status int
	body   string
	header http.Header
	asked  []string
}

func (a *answering) RoundTrip(r *http.Request) (*http.Response, error) {
	var body []byte
	if r.Body != nil {
		body, _ = io.ReadAll(r.Body)
	}
	a.asked = append(a.asked, string(body))
	return &http.Response{StatusCode: a.status, Header: a.header.Clone(), Body: io.NopCloser(strings.NewReader(a.body)), Request: r}, nil
}

// kinds is all that Folio asks of providers with something that it sends.
func kinds(answer *answering) map[string]func(context.Context) error {
	openAI := newOpenAI("https://api.openai.com/v1", "k", "", 1<<20, nil)
	claude := newAnthropic("https://api.anthropic.com", "k", "", 1<<20, nil)
	google := newGemini("https://generativelanguage.googleapis.com/v1beta", "k", "", 1<<20, nil)
	openAI.client.Transport, claude.client.Transport, google.client.Transport = answer, answer, answer
	out := make(map[string]func(context.Context) error)
	for name, p := range map[string]provider{"OpenAI": openAI, "Anthropic": claude, "Gemini": google} {
		out[name+" chat"] = func(ctx context.Context) error {
			_, err := p.complete(ctx, completionRequest{Model: "m", Messages: []message{{Role: "user", Content: "hi"}}}, nil)
			return err
		}
		out[name+" search"] = func(ctx context.Context) error {
			_, _, err := p.searchWithOptions(ctx, ModelChoice{Model: "m"}, "q", 5, "", "")
			return err
		}
		if name == "Anthropic" {
			continue
		}
		out[name+" vectors"] = func(ctx context.Context) error {
			_, err := p.embed(ctx, "m", []string{"a"}, embedDocument)
			return err
		}
		out[name+" batch"] = func(ctx context.Context) error {
			_, err := p.(batchEmbedder).startEmbedBatch(ctx, "m", []string{"a"})
			return err
		}
		out[name+" picture"] = func(ctx context.Context) error {
			_, err := p.generateImage(ctx, "m", "a cat", nil)
			return err
		}
		out[name+" changed picture"] = func(ctx context.Context) error {
			_, err := p.generateImage(ctx, "m", "a cat", &picture{data: []byte("x"), mediaType: "image/png"})
			return err
		}
		out[name+" recording"] = func(ctx context.Context) error {
			_, err := p.transcribe(ctx, "m", sound{[]byte("la"), "mp3"})
			return err
		}
	}
	return out
}

func TestTheSameErrorForAllKindsOfRequests(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		is     func(error) bool
	}{
		{400, `{"error":{"message":"This model's maximum context length is 8192 tokens."}}`, func(err error) bool { return errors.Is(err, errTooLong) }},
		{422, `{"error":{"message":"Unknown field: foo"}}`, func(err error) bool { return refused(err, 422) }},
		{429, `{"error":{"message":"Slow down"}}`, func(err error) bool {
			status, ok := errors.AsType[statusError](err)
			return ok && status == statusError{429, 7 * time.Second}
		}},
		{503, `maximum context length`, func(err error) bool { return refused(err, 503) }},
		{302, `elsewhere`, func(err error) bool { return refused(err, 302) }},
	} {
		answer := &answering{status: tc.status, body: tc.body, header: http.Header{"Retry-After": {"7"}, "Location": {"https://other.example"}}}
		for name, ask := range kinds(answer) {
			answer.asked = nil
			err := ask(t.Context())
			tries := 1
			if name == "Anthropic chat" && tc.status == 422 {
				tries = 2 // The field could be the one for the cache, so it goes without that.
			}
			if !tc.is(err) || len(answer.asked) != tries {
				t.Errorf("%s with %d: %v after %d requests", name, tc.status, err, len(answer.asked))
			}
		}
	}
}

// A proxy can say that it created an answer.
func TestACreatedAnswerIsAnAnswer(t *testing.T) {
	answer := &answering{status: 201, header: http.Header{"Content-Type": {"application/json"}}, body: `{"id":"x","name":"x",
		"choices":[{"message":{"content":"Hi"},"finish_reason":"stop"}],
		"role":"assistant","content":[{"type":"text","text":"Hi"}],"stop_reason":"end_turn",
		"candidates":[{"content":{"role":"model","parts":[{"text":"Hi"}]},"finishReason":"STOP"}],
		"data":[{"index":0,"embedding":[1]}],"embeddings":[{"values":[1]}],"text":"Hi"}`}
	for name, ask := range kinds(answer) {
		err := ask(t.Context())
		if strings.HasSuffix(name, "picture") && errors.Is(err, errImage) {
			continue // There is none in the answer, but it was read.
		}
		if err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	p := newOpenAI("https://provider.example/v1", "k", "", 1<<20, nil)
	p.client.Transport = &answering{status: 201, body: `{"data":[{"id":"m"}]}`}
	if models, err := p.listModels(t.Context()); err != nil || len(models) != 1 {
		t.Errorf("models: %+v, %v", models, err)
	}
}

// Only what Folio sends can be too long or have a field too much. A batch job that is gone
// stays gone, whatever words the provider has for that.
func TestARequestWithoutContentIsNeverTooLong(t *testing.T) {
	answer := &answering{status: 404, body: "no job with this context length"}
	openAI := newOpenAI("https://api.openai.com/v1", "k", "", 1<<20, nil)
	google := newGemini("https://generativelanguage.googleapis.com/v1beta", "k", "", 1<<20, nil)
	openAI.client.Transport, google.client.Transport = answer, answer
	for _, p := range []batchEmbedder{openAI, google} {
		if _, err := p.pollEmbedBatch(t.Context(), batchEmbedJob{ID: "batches/1"}, 1); !refused(err, 404) {
			t.Errorf("%T asked about a job: %v", p, err)
		}
		if _, err := p.downloadEmbedBatch(t.Context(), "files/1", 1); !refused(err, 404) {
			t.Errorf("%T loaded vectors: %v", p, err)
		}
	}
	for _, p := range []provider{openAI, google, newAnthropicWith(answer)} {
		if _, err := p.listModels(t.Context()); err == nil || !strings.Contains(err.Error(), "HTTP 404") {
			t.Errorf("%T listed models: %v", p, err)
		}
	}
}

func newAnthropicWith(answer http.RoundTripper) *anthropicProvider {
	p := newAnthropic("https://api.anthropic.com", "k", "", 1<<20, nil)
	p.client.Transport = answer
	return p
}

// A provider finds a request in its cache only when it is the same text.
func TestTheSameRequestIsTheSameText(t *testing.T) {
	answer := &answering{status: 503}
	for name, ask := range kinds(answer) {
		if slices.Contains([]string{"OpenAI batch", "OpenAI changed picture", "OpenAI recording"}, name) {
			continue // A form has a new boundary each time.
		}
		answer.asked = nil
		for range 20 {
			ask(t.Context())
		}
		if same := slices.Compact(answer.asked); len(same) != 1 {
			t.Errorf("%s: %q", name, same)
		}
	}
}
