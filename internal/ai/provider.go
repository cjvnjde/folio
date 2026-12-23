// Package ai produces proposals against immutable editor snapshots. It has no
// access to the vault's mutation API.
package ai

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json/jsontext"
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

type completionRequest struct {
	Model           string           `json:"model"`
	ReasoningEffort string           `json:"reasoning_effort,omitempty"`
	Stream          bool             `json:"stream"`
	Messages        []message        `json:"messages"`
	Tools           []jsontext.Value `json:"tools,omitempty"`
}

type message struct {
	Role       string     `json:"role"`
	Content    any        `json:"content,omitempty"`
	ToolCalls  []toolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
}

type toolCall struct {
	Index    *int   `json:"index,omitempty"` // only present on streamed fragments
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

type completion struct {
	Content   string     `json:"content"`
	ToolCalls []toolCall `json:"tool_calls"`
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

type completionChunk struct {
	Choices []struct {
		Delta        completion `json:"delta"`
		Message      completion `json:"message"`
		FinishReason string     `json:"finish_reason"`
	} `json:"choices"`
	Error any `json:"error"`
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

func (p *openAI) complete(ctx context.Context, in completionRequest, stream func(string)) (completion, error) {
	in.Stream = true
	res, err := p.post(ctx, "/chat/completions", "text/event-stream", in)
	if err != nil {
		return completion{}, err
	}
	defer res.Body.Close()
	return p.readCompletion(res.Body, res.Header.Get("Content-Type"), stream)
}

func (p *openAI) readCompletion(r io.Reader, contentType string, stream func(string)) (completion, error) {
	// Bound transport overhead independently of generated text (reasoning
	// tokens, usage, logprobs). Never treat an EOF as an edit completion.
	body := io.LimitReader(r, 32<<20)
	remaining := p.maxOutput
	var text strings.Builder
	var calls []toolCall
	var arguments [8]strings.Builder // parallel calls can arrive interleaved
	stopped := false
	accept := func(data []byte) error {
		var c completionChunk
		if json.Unmarshal(data, &c) != nil || c.Error != nil {
			return errProvider
		}
		if len(c.Choices) == 0 {
			return nil // optional usage trailer
		}
		if len(c.Choices) != 1 || stopped {
			return errIncomplete
		}
		choice := c.Choices[0]
		delta := choice.Delta
		if delta.Content == "" && len(delta.ToolCalls) == 0 {
			delta = choice.Message
		}
		remaining -= len(delta.Content)
		if remaining < 0 {
			return errBudget
		}
		for i, part := range delta.ToolCalls {
			if part.Index != nil {
				i = *part.Index
			}
			if i < 0 || i >= len(arguments) {
				return errIncomplete
			}
			remaining -= len(part.ID) + len(part.Type) + len(part.Function.Name) + len(part.Function.Arguments)
			if remaining < 0 {
				return errBudget
			}
			for len(calls) <= i {
				calls = append(calls, toolCall{})
			}
			call := &calls[i]
			if part.Type != "" && part.Type != "function" || len(call.ID)+len(part.ID) > 256 || len(call.Function.Name)+len(part.Function.Name) > 64 {
				return errIncomplete
			}
			call.Type = "function"
			call.ID += part.ID
			call.Function.Name += part.Function.Name
			arguments[i].WriteString(part.Function.Arguments)
		}
		switch choice.FinishReason {
		case "tool_calls":
			if len(calls) == 0 {
				return errIncomplete
			}
			stopped = true
		case "stop":
			stopped = true
		case "":
		default:
			return errIncomplete
		}
		if delta.Content != "" {
			text.WriteString(delta.Content)
			if stream != nil && len(calls) == 0 {
				stream(delta.Content)
			}
		}
		return nil
	}
	if strings.HasPrefix(contentType, "application/json") {
		// Some compatible servers ignore stream:true.
		data, err := io.ReadAll(io.LimitReader(body, int64(p.maxOutput)*6+(128<<10)))
		if err != nil {
			return completion{}, errProvider
		}
		if err := accept(data); err != nil {
			return completion{}, err
		}
	} else {
		scan := bufio.NewScanner(body)
		scan.Buffer(nil, p.maxOutput*6+(128<<10))
		for scan.Scan() {
			line := scan.Bytes()
			data, found := bytes.CutPrefix(line, []byte("data:"))
			if !found {
				continue
			}
			data = bytes.TrimSpace(data)
			if bytes.Equal(data, []byte("[DONE]")) {
				stopped = true
				break
			}
			if err := accept(data); err != nil {
				return completion{}, err
			}
			if stopped {
				break
			}
		}
		if scan.Err() != nil {
			return completion{}, errProvider
		}
	}
	if !stopped || len(calls) == 0 && strings.TrimSpace(text.String()) == "" {
		return completion{}, errIncomplete
	}
	for i := range calls {
		call := &calls[i]
		if call.ID == "" || call.Function.Name == "" {
			return completion{}, errIncomplete
		}
		for _, prior := range calls[:i] {
			if prior.ID == call.ID {
				return completion{}, errIncomplete
			}
		}
		// Some providers send nothing for a call without arguments.
		call.Function.Arguments = cmp.Or(arguments[i].String(), "{}")
	}
	return completion{Content: text.String(), ToolCalls: calls}, nil
}
