package ai

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"folio/internal/tools"
)

// ProviderConfig is an AI provider from AI_PROVIDERS.
type ProviderConfig struct {
	Name     string           `json:"name"`
	URL      string           `json:"url"`
	Protocol ProviderProtocol `json:"protocol,omitempty"`
	Key      string           `json:"key"`
	KeyFile  string           `json:"keyFile"`
}

var providerNames = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9-]{0,23}$`)

// ValidProviderName reports whether name is a valid provider identifier.
func ValidProviderName(name string) bool { return providerNames.MatchString(name) }

// ParseProviders reads AI_PROVIDERS. Its errors never repeat what is in it, because
// it can hold API keys.
func ParseProviders(raw string) ([]ProviderConfig, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var list []ProviderConfig
	if json.Unmarshal([]byte(raw), &list, json.RejectUnknownMembers(true)) != nil {
		return nil, errors.New("AI_PROVIDERS must be a JSON list of providers with name, url, and key or keyFile")
	}
	seen := map[string]bool{}
	for i, p := range list {
		key := strings.ToLower(p.Name)
		if !ValidProviderName(p.Name) || seen[key] {
			return nil, fmt.Errorf("AI_PROVIDERS: entry %d needs a name of its own, up to 24 letters, digits and hyphens that start with a letter", i+1)
		}
		seen[key] = true
		u, err := url.Parse(strings.TrimSpace(p.URL))
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
			return nil, fmt.Errorf("AI_PROVIDERS: %s needs an HTTP or HTTPS url without credentials, query or fragment", p.Name)
		}
		if !ValidProviderProtocol(p.Protocol) {
			return nil, fmt.Errorf("AI_PROVIDERS: %s has an unsupported protocol", p.Name)
		}
	}
	return list, nil
}

// A provider accepts data, never executable tools or callbacks into the vault.
type provider interface {
	listModels(context.Context) ([]AvailableModel, error)
	complete(context.Context, completionRequest, func(string)) (completion, error)
	generateImage(ctx context.Context, model, prompt string, source *picture) (picture, error)
	transcribe(ctx context.Context, model string, audio sound) (string, error)
	// searches tells whether it has a web search, and search uses it.
	searches() bool
	search(ctx context.Context, model ModelChoice, query string, results int) ([]tools.WebResult, used, error)
	searchWithOptions(ctx context.Context, model ModelChoice, query string, results int, engine, mode string) ([]tools.WebResult, used, error)
	// embed returns L2-normalized embedding vectors for inputs.
	embed(ctx context.Context, model string, inputs []string, purpose embedPurpose) ([][]float32, error)
}

type embedPurpose int

const (
	embedDocument embedPurpose = iota
	embedQuery
)

type openAI struct {
	endpoint, key string
	client        *http.Client
	maxOutput     int
	// How long an answer may stay silent. A model can think for minutes, and not
	// every provider says so meanwhile.
	silence time.Duration
	// How long it may do nothing but say that it still works. OpenRouter does that for as
	// long as the connection is open, also when nobody works on the answer any more.
	wordless   time.Duration
	router     bool        // the provider is OpenRouter, which has fields of its own
	nativeKind string      // "", "openrouter", "openai", "gemini", "anthropic"
	local      bool        // allowlisted local host (e.g. Ollama, llama-server), where an API key is optional
	uncount    atomic.Bool // it turned down to be asked for the number of tokens
	uncacheKey sync.Map    // models for which it turned down prompt_cache_key
	uncached   sync.Map    // models for which it turned down cache_control
}

func newProvider(cfg Settings) *openAI {
	return newOpenAI(cfg.BaseURL, cfg.Key, cfg.KeyFile, cfg.MaxOutput, nil)
}

func newOpenAI(baseURL, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error)) *openAI {
	base, err := url.Parse(strings.TrimSpace(baseURL))
	router := err == nil && base.Hostname() == "openrouter.ai"
	return newOpenAIWithRouter(baseURL, key, keyFile, maxOutput, dialContext, router)
}

func newOpenAIWithRouter(baseURL, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error), router bool) *openAI {
	p := &openAI{
		key:       readKey(key, keyFile),
		maxOutput: maxOutput,
		silence:   15 * time.Minute,
		wordless:  time.Hour,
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

var (
	errProvider   = errors.New("The AI endpoint could not complete this request. Check the model and connection.")
	errTimeout    = errors.New("The AI endpoint took too long to answer. Try again.")
	errIncomplete = errors.New("The AI response was incomplete. Try a smaller scope.")
	errCut        = errors.New("The connection to the AI endpoint was lost during the answer. Try again.")
	errTooLong    = errors.New("This is more than the model can read at once. Select a smaller passage, start a new chat or choose another model.")
	errBudget     = errors.New("The AI response exceeded the output budget. Try a smaller scope.")
)

// The HTTP status of a refused request, without the provider's own message.
type statusError struct {
	code int
	wait time.Duration // that the provider asks for before another try
}

func (e statusError) Error() string {
	switch {
	case e.code == http.StatusTooManyRequests:
		return "The AI endpoint has too many requests now (HTTP 429). Try again later."
	case e.code == http.StatusPaymentRequired:
		return "The AI endpoint wants a payment first (HTTP 402). Check your credits there."
	case e.code >= 500:
		return fmt.Sprintf("The AI endpoint has a problem (HTTP %d). Try again later.", e.code)
	}
	return fmt.Sprintf("AI endpoint returned HTTP %d. Check the model and credentials.", e.code)
}

// reported is the error that an answer tells although its status is 200, because it was
// noticed too late for another one. A status in it counts like one of the answer.
func reported(problem any) error {
	fields, _ := problem.(map[string]any)
	// Most send a number, and proxies the same as a text.
	code, _ := strconv.Atoi(fmt.Sprint(fields["code"]))
	if code < 400 || code > 599 {
		return errProvider
	}
	return statusError{code: code}
}

// rejectedFieldError is a 4xx refusal that appears to be caused by an optional request field.
// It unwraps to statusError so callers checking HTTP status codes still see the status.
type rejectedFieldError struct {
	status statusError
	field  string // "stream_options", "prompt_cache_key", "cache_control", or ""
}

func (e rejectedFieldError) Error() string { return e.status.Error() }
func (e rejectedFieldError) Unwrap() error { return e.status }

// unknownField reports whether a 4xx error body looks like a schema rejection of an extra field.
func unknownField(reason []byte) bool {
	lower := bytes.ToLower(reason)
	for _, words := range []string{
		"unknown field", "unknown parameter", "unknown name",
		"unrecognized request argument", "unrecognized field",
		"extra inputs are not permitted", "extra_forbidden",
		"additional properties are not allowed", "unexpected field",
	} {
		if bytes.Contains(lower, []byte(words)) {
			return true
		}
	}
	return false
}

// refused tells whether an error is this status.
func refused(err error, code int) bool {
	e, ok := errors.AsType[statusError](err)
	return ok && e.code == code
}

func (p *openAI) post(ctx context.Context, path, accept string, in any) (*http.Response, error) {
	// The same request has to be the same text each time, or a provider can miss its cache.
	payload, err := json.Marshal(in, json.Deterministic(true))
	if err != nil {
		return nil, errProvider
	}
	return p.postBody(ctx, path, accept, "application/json", bytes.NewReader(payload))
}

func (p *openAI) postBody(ctx context.Context, path, accept, contentType string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.endpoint+path, body)
	if err != nil {
		return nil, errProvider
	}
	req.Header.Set("Content-Type", contentType)
	if p.key != "" {
		req.Header.Set("Authorization", "Bearer "+p.key)
	}
	req.Header.Set("Accept", accept)
	res, err := p.client.Do(req)
	if err != nil {
		return nil, errProvider
	}
	if res.StatusCode != http.StatusOK {
		defer res.Body.Close()
		reason, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
		status := statusError{res.StatusCode, retryAfter(res.Header)}
		if res.StatusCode < 500 {
			switch {
			case tooLong(reason):
				return nil, errTooLong
			case bytes.Contains(reason, []byte("stream_options")):
				return nil, rejectedFieldError{status, "stream_options"}
			case bytes.Contains(reason, []byte("prompt_cache_key")):
				return nil, rejectedFieldError{status, "prompt_cache_key"}
			case bytes.Contains(reason, []byte("cache_control")):
				return nil, rejectedFieldError{status, "cache_control"}
			case unknownField(reason):
				return nil, rejectedFieldError{status, ""}
			}
		}
		return nil, status
	}
	return res, nil
}

// retryAfter is how long a provider wants Folio to wait, or 0.
func retryAfter(h http.Header) time.Duration {
	value := h.Get("Retry-After")
	if seconds, err := strconv.Atoi(value); err == nil {
		return max(0, time.Duration(seconds)*time.Second)
	}
	if at, err := http.ParseTime(value); err == nil {
		return max(0, time.Until(at))
	}
	return 0
}

// tooLong tells from the provider's error whether the request did not fit in what
// the model reads. OpenAI has a code for it, and others only say so.
func tooLong(reason []byte) bool {
	reason = bytes.ToLower(reason)
	for _, words := range []string{
		"context_length_exceeded", "context length", "context window",
		"prompt is too long", "exceed context limit", // Anthropic
		"exceeds the maximum number of tokens allowed", // Gemini
	} {
		if bytes.Contains(reason, []byte(words)) {
			return true
		}
	}
	return false
}
