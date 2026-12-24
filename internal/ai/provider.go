package ai

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
)

// A provider accepts data, never executable tools or callbacks into the vault.
type provider interface {
	listModels(context.Context) ([]AvailableModel, error)
	complete(context.Context, completionRequest, func(string)) (completion, error)
	generateImage(ctx context.Context, model, prompt string, source *picture) (picture, error)
	transcribe(ctx context.Context, model string, audio sound) (string, error)
}

type openAI struct {
	endpoint, key string
	client        *http.Client
	maxOutput     int
}

func newProvider(cfg Settings) *openAI {
	p := &openAI{
		key:       strings.TrimSpace(cfg.Key),
		maxOutput: cfg.MaxOutput,
		// Each request is bounded by its context. A timeout here would also cut
		// off an answer that is still streaming.
		client: &http.Client{
			// A redirected POST could disclose both context and credentials.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	if cfg.KeyFile != "" {
		key, _ := os.ReadFile(cfg.KeyFile)
		p.key = strings.TrimSpace(string(key))
	}
	base, err := url.Parse(strings.TrimSpace(cfg.BaseURL))
	if err == nil && (base.Scheme == "https" || base.Scheme == "http") && base.Hostname() != "" && base.User == nil && base.RawQuery == "" && !base.ForceQuery && base.Fragment == "" {
		p.endpoint = strings.TrimRight(base.String(), "/")
	}
	return p
}

var (
	errProvider   = errors.New("The AI endpoint could not complete this request. Check the model and connection.")
	errTimeout    = errors.New("The AI endpoint took too long to answer. Try again.")
	errIncomplete = errors.New("The AI response was incomplete. Try a smaller scope.")
	errTooLong    = errors.New("This is more than the model can read at once. Select a smaller passage, start a new chat or choose another model.")
	errBudget     = errors.New("The AI response exceeded the output budget. Try a smaller scope.")
)

// The HTTP status of a refused request, without the provider's own message.
type statusError int

func (e statusError) Error() string {
	return fmt.Sprintf("AI endpoint returned HTTP %d. Check the model and credentials.", int(e))
}

func (p *openAI) post(ctx context.Context, path, accept string, in any) (*http.Response, error) {
	payload, err := json.Marshal(in)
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
	req.Header.Set("Authorization", "Bearer "+p.key)
	req.Header.Set("Accept", accept)
	res, err := p.client.Do(req)
	if err != nil {
		return nil, errProvider
	}
	if res.StatusCode != http.StatusOK {
		defer res.Body.Close()
		reason, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
		if res.StatusCode < 500 && tooLong(reason) {
			return nil, errTooLong
		}
		return nil, statusError(res.StatusCode)
	}
	return res, nil
}

// tooLong tells from the provider's error whether the request did not fit in what
// the model reads. OpenAI has a code for it, and others only say so.
func tooLong(reason []byte) bool {
	reason = bytes.ToLower(reason)
	for _, words := range []string{"context_length_exceeded", "context length", "context window", "prompt is too long"} {
		if bytes.Contains(reason, []byte(words)) {
			return true
		}
	}
	return false
}
