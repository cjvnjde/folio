// Package ai produces proposals against immutable editor snapshots. It has no
// access to the vault's mutation API.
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
	"strconv"
	"strings"
)

// A provider accepts data, never executable tools or callbacks into the vault.
type provider interface {
	listModels(context.Context) ([]AvailableModel, error)
	complete(context.Context, completionRequest, func(string)) (completion, error)
	generateImage(context.Context, ImageRequest) ([]byte, string, error)
}

type openAI struct {
	endpoint, key string
	client        *http.Client
	maxOutput     int
}

func budget(name string, fallback, ceiling int) int {
	raw := os.Getenv(name)
	if raw == "" {
		return fallback
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > ceiling {
		return 0
	}
	return n
}

func configuredProvider() (*openAI, int) {
	p := &openAI{
		key:       strings.TrimSpace(os.Getenv("AI_API_KEY")),
		maxOutput: budget("AI_MAX_OUTPUT_BYTES", 65536, 262144),
		// Each request is bounded by its context. A timeout here would also cut
		// off an answer that is still streaming.
		client: &http.Client{
			// A redirected POST could disclose both context and credentials.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	if path := os.Getenv("AI_API_KEY_FILE"); path != "" {
		key, _ := os.ReadFile(path)
		p.key = strings.TrimSpace(string(key))
	}
	base, err := url.Parse(strings.TrimSpace(os.Getenv("AI_BASE_URL")))
	if err == nil && (base.Scheme == "https" || base.Scheme == "http") && base.Hostname() != "" && base.User == nil && base.RawQuery == "" && !base.ForceQuery && base.Fragment == "" {
		p.endpoint = strings.TrimRight(base.String(), "/")
	}
	return p, budget("AI_MAX_CALLS", 32, 128)
}

var (
	errProvider   = errors.New("The AI endpoint could not complete this request. Check the model and connection.")
	errTimeout    = errors.New("The AI endpoint took too long to answer. Try again.")
	errIncomplete = errors.New("The AI response was incomplete. Try a smaller scope.")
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
		res.Body.Close()
		return nil, statusError(res.StatusCode)
	}
	return res, nil
}
