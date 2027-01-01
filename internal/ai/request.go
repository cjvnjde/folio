package ai

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
)

// All that Folio asks of a provider goes through send: chats, pictures, recordings, vectors,
// batches, searches and lists of models. So the same answer of a provider is the same error
// everywhere.

// providerRequest is one request. Each adapter has a send of its own, which adds the key.
type providerRequest struct {
	method, url string
	body        []byte
	contentType string // of the body, JSON if it is empty
	accept      string
}

// send gives an answer that is there, or the reason why there is none. The headers are those of
// the adapter, with the key.
func (r providerRequest) send(ctx context.Context, client *http.Client, headers map[string]string) (*http.Response, error) {
	var body io.Reader
	if r.body != nil {
		body = bytes.NewReader(r.body)
	}
	req, err := http.NewRequestWithContext(ctx, r.method, r.url, body)
	if err != nil {
		return nil, errProvider
	}
	if r.body != nil {
		req.Header.Set("Content-Type", cmp.Or(r.contentType, "application/json"))
	}
	if r.accept != "" {
		req.Header.Set("Accept", r.accept)
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, errProvider
	}
	if res.StatusCode == http.StatusOK || res.StatusCode == http.StatusCreated {
		return res, nil
	}
	defer res.Body.Close()
	reason, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	status := statusError{res.StatusCode, retryAfter(res.Header)}
	if r.body == nil || res.StatusCode >= 500 {
		return nil, status // Only what was sent can be too long or have a field too much.
	}
	if tooLong(reason) {
		return nil, errTooLong
	}
	for _, field := range []string{"stream_options", "prompt_cache_key", "cache_control"} {
		if bytes.Contains(reason, []byte(field)) {
			return nil, rejectedFieldError{status, field}
		}
	}
	if unknownField(reason) {
		return nil, rejectedFieldError{status, ""}
	}
	return nil, status
}

// readJSON reads an answer of up to limit bytes, and closes it.
func readJSON(res *http.Response, limit int64, out any, opts ...json.Options) error {
	defer res.Body.Close()
	body := &io.LimitedReader{R: res.Body, N: limit + 1}
	if err := json.UnmarshalRead(body, out, opts...); err != nil {
		return err
	}
	if body.N == 0 {
		return errBudget
	}
	return nil
}

func newHardenedClient(dialContext func(context.Context, string, string) (net.Conn, error)) *http.Client {
	client := &http.Client{
		// A redirected POST could disclose both context and credentials.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	if dialContext != nil {
		t := http.DefaultTransport.(*http.Transport).Clone()
		t.Proxy = nil
		t.DialContext = dialContext
		client.Transport = t
	}
	return client
}

// marshalCanonicalJSON encodes v with sorted object keys across nested maps so
// identical conversation prefixes serialize byte-identically for prompt caching.
func marshalCanonicalJSON(v any) ([]byte, error) {
	return schemas.MarshalDeeplySorted(v)
}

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
