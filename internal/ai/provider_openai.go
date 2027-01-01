package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"mime/multipart"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
)

// openAI speaks the protocol of OpenAI, which OpenRouter and most other providers and
// local servers have too.
type openAI struct {
	endpoint, key string
	client        *http.Client
	maxOutput     int
	patience
	router     bool        // the provider is OpenRouter, which has fields of its own
	nativeKind string      // "", "openrouter", "openai", "gemini", "anthropic"
	local      bool        // allowlisted local host (e.g. Ollama, llama-server), where an API key is optional
	uncount    atomic.Bool // it turned down to be asked for the number of tokens
	uncacheKey sync.Map    // models for which it turned down prompt_cache_key
	uncached   sync.Map    // models for which it turned down cache_control
}

func newOpenAIWithRouter(baseURL, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error), router bool) *openAI {
	p := &openAI{
		key:       readKey(key, keyFile),
		maxOutput: maxOutput,
		patience:  usualPatience,
		router:    router,
		// Each request is bounded by its context. A timeout here would also cut
		// off an answer that is still streaming.
		client: newHardenedClient(dialContext),
	}
	base, err := url.Parse(strings.TrimSpace(baseURL))
	if err == nil && (base.Scheme == "https" || base.Scheme == "http") && base.Hostname() != "" && base.User == nil && base.RawQuery == "" && !base.ForceQuery && base.Fragment == "" {
		p.endpoint = strings.TrimRight(base.String(), "/")
		host := strings.ToLower(base.Hostname())
		if router || host == "openrouter.ai" {
			p.router = true
		}
		switch host {
		case "openrouter.ai":
			p.nativeKind = "openrouter"
		case "api.openai.com":
			p.nativeKind = "openai"
		case "generativelanguage.googleapis.com":
			p.nativeKind = "gemini"
		case "api.anthropic.com":
			p.nativeKind = "anthropic"
		}
	}
	return p
}

// send takes a path of the API as the address.
func (p *openAI) send(ctx context.Context, r providerRequest) (*http.Response, error) {
	headers := map[string]string{}
	if p.key != "" {
		headers["Authorization"] = "Bearer " + p.key
	}
	r.url = p.endpoint + r.url
	return r.send(ctx, p.client, headers)
}

func (p *openAI) post(ctx context.Context, path, accept string, in any) (*http.Response, error) {
	// The same request has to be the same text each time, or a provider can miss its cache.
	payload, err := json.Marshal(in, json.Deterministic(true))
	if err != nil {
		return nil, errProvider
	}
	return p.send(ctx, providerRequest{method: http.MethodPost, url: path, body: payload, accept: accept})
}

// postForm sends a form with a file.
func (p *openAI) postForm(ctx context.Context, path string, form *multipart.Writer, body *bytes.Buffer) (*http.Response, error) {
	return p.send(ctx, providerRequest{method: http.MethodPost, url: path, body: body.Bytes(), contentType: form.FormDataContentType(), accept: "application/json"})
}

// isClaudeModel reports whether model looks like an Anthropic Claude model ID.
func isClaudeModel(model string) bool {
	return strings.Contains(strings.ToLower(model), "claude")
}

// cacheKey returns a deterministic prompt_cache_key of at most 64 bytes (OpenAI's limit).
func cacheKey(chat string) string {
	if len(chat) <= 64 {
		return chat
	}
	sum := sha256.Sum256([]byte(chat))
	return hex.EncodeToString(sum[:])
}

func (p *openAI) complete(ctx context.Context, in completionRequest, stream func(string)) (completion, error) {
	in.Stream = true
	if !p.uncount.Load() {
		in.Count = &countTokens{true}
	}
	if p.router {
		in.Session = in.chat
	} else if in.chat != "" {
		if _, skip := p.uncacheKey.Load(in.Model); !skip {
			in.CacheKey = cacheKey(in.chat)
		}
	}
	if isClaudeModel(in.Model) {
		if _, skip := p.uncached.Load(in.Model); !skip {
			in.Cache = &cacheControl{"ephemeral"}
		}
	}
	return p.answer(ctx, p.maxOutput, listener{stream, in.calling}, func(ctx context.Context) (*http.Response, error) {
		return p.postCompletion(ctx, in)
	}, openAIEvents)
}

// postCompletion leaves out the optional fields that this endpoint refuses, and remembers them.
func (p *openAI) postCompletion(ctx context.Context, in completionRequest) (*http.Response, error) {
	var strippedKey, strippedCache bool
	for {
		res, err := p.post(ctx, "/chat/completions", "text/event-stream", in)
		if err == nil {
			if strippedKey {
				p.uncacheKey.Store(in.Model, struct{}{})
			}
			if strippedCache {
				p.uncached.Store(in.Model, struct{}{})
			}
			return res, nil
		}
		rejected, ok := errors.AsType[rejectedFieldError](err)
		if !ok {
			return nil, err
		}
		switch {
		case rejected.field == "stream_options" && in.Count != nil:
			p.uncount.Store(true)
			in.Count = nil
		case rejected.field == "prompt_cache_key" && in.CacheKey != "":
			p.uncacheKey.Store(in.Model, struct{}{})
			in.CacheKey = ""
		case rejected.field == "cache_control" && in.Cache != nil:
			p.uncached.Store(in.Model, struct{}{})
			in.Cache = nil
		case rejected.field == "" && in.CacheKey != "":
			strippedKey = true
			in.CacheKey = ""
		case rejected.field == "" && in.Cache != nil:
			strippedCache = true
			in.Cache = nil
		default:
			return nil, rejected.status
		}
	}
}

// openAIEvents reads the chunks of Chat Completions.
func openAIEvents(a *assembly) events {
	return events{marked: true, whole: a.add, event: func(data []byte) (bool, error) {
		if a.finished {
			a.count(data)
			return a.used != used{}, nil
		}
		err := a.add(data)
		return a.finished && a.used != used{}, err
	}}
}

type completionChunk struct {
	Choices []struct {
		Delta        completion `json:"delta"`
		Message      completion `json:"message"`
		FinishReason string     `json:"finish_reason"`
	} `json:"choices"`
	Usage jsontext.Value `json:"usage"`
	Error any            `json:"error"`
}

func (a *assembly) add(data []byte) error {
	var chunk completionChunk
	if json.Unmarshal(data, &chunk) != nil {
		return errProvider
	}
	if chunk.Error != nil {
		if tooLong(data) {
			return errTooLong
		}
		return reported(chunk.Error)
	}
	a.tally(chunk.Usage)
	if len(chunk.Choices) == 0 {
		return nil
	}
	if len(chunk.Choices) != 1 {
		return errIncomplete
	}
	choice := chunk.Choices[0]
	delta := choice.Delta
	if delta.empty() && a.text.Len() == 0 && len(a.calls) == 0 {
		// A complete answer in one piece. Some providers also repeat the whole
		// text here at the end of a stream.
		delta = choice.Message
	}
	if !delta.empty() {
		a.said()
	}
	a.reasoning.add(delta.reasoning)
	for i, part := range delta.ToolCalls {
		if part.Index != nil {
			i = *part.Index
		}
		if err := a.addCall(i, part); err != nil {
			return err
		}
	}
	if a.remaining -= len(delta.Content); a.remaining < 0 {
		return errBudget
	}
	if delta.Content != "" {
		a.text.WriteString(delta.Content)
		if a.to.text != nil && len(a.calls) == 0 {
			a.to.text(delta.Content)
		}
	}
	switch choice.FinishReason {
	case "":
	case "stop":
		a.finished = true
	case "tool_calls":
		if len(a.calls) == 0 {
			return errIncomplete
		}
		a.finished = true
	case "length":
		a.finished, a.cut = true, true
	case "error":
		return errProvider
	case "content_filter":
		return errBlocked
	default:
		return errIncomplete
	}
	return nil
}

// count takes the number of tokens from what follows an answer. A mistake there
// doesn't spoil the answer.
func (a *assembly) count(data []byte) {
	var chunk struct {
		Usage jsontext.Value `json:"usage"`
	}
	if json.Unmarshal(data, &chunk) == nil {
		a.tally(chunk.Usage)
	}
}

func (a *assembly) tally(raw jsontext.Value) {
	if u := tally(raw); u.Read+u.Written > 0 {
		a.used = u
	}
}
