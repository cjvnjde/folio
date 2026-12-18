// Package ai produces proposals against immutable editor snapshots. It has no
// access to the vault's mutation API.
package ai

import (
	"bufio"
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
	"time"
)

// A provider accepts data, never executable tools or callbacks into the vault.
type provider interface {
	complete(context.Context, string, input, []string, func(string)) (string, error)
}

type openAI struct {
	endpoint, model, key string
	client               *http.Client
	maxOutput            int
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
		model:     strings.TrimSpace(os.Getenv("AI_MODEL")),
		key:       strings.TrimSpace(os.Getenv("AI_API_KEY")),
		maxOutput: budget("AI_MAX_OUTPUT_BYTES", 65536, 262144),
		client: &http.Client{
			Timeout: 3 * time.Minute,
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
	errIncomplete = errors.New("The AI response was incomplete. Try a smaller scope.")
	errBudget     = errors.New("The AI response exceeded the output budget. Try a smaller scope.")
)

type completionChunk struct {
	Choices []struct {
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Error any `json:"error"`
}

func (p *openAI) complete(ctx context.Context, policy string, in input, images []string, stream func(string)) (string, error) {
	text, err := json.Marshal(in)
	if err != nil {
		return "", errProvider
	}
	var content any = string(text)
	if len(images) != 0 {
		parts := []any{map[string]any{"type": "text", "text": content}}
		for _, image := range images {
			parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": image}})
		}
		content = parts
	}
	payload, err := json.Marshal(map[string]any{
		"model": p.model, "stream": true,
		"messages": []any{
			map[string]string{"role": "system", "content": policy},
			map[string]any{"role": "user", "content": content},
		},
	})
	if err != nil {
		return "", errProvider
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.endpoint+"/chat/completions", bytes.NewReader(payload))
	if err != nil {
		return "", errProvider
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+p.key)
	req.Header.Set("Accept", "text/event-stream")
	res, err := p.client.Do(req)
	if err != nil {
		return "", errProvider
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("AI endpoint returned HTTP %d. Check the model and credentials.", res.StatusCode)
	}
	// Bound transport overhead independently of generated text (reasoning
	// tokens, usage, logprobs). Never treat an EOF as an edit completion.
	body := io.LimitReader(res.Body, 32<<20)
	var result strings.Builder
	stopped := false
	accept := func(data []byte) error {
		var c completionChunk
		if json.Unmarshal(data, &c) != nil || c.Error != nil {
			return errProvider
		}
		if len(c.Choices) == 0 {
			return nil
		} // optional usage trailer
		if len(c.Choices) != 1 || stopped {
			return errIncomplete
		}
		choice := c.Choices[0]
		switch choice.FinishReason {
		case "stop":
			stopped = true
		case "":
		default:
			return errIncomplete
		}
		delta := choice.Delta.Content
		if delta == "" {
			delta = choice.Message.Content
		}
		if result.Len()+len(delta) > p.maxOutput {
			return errBudget
		}
		if delta != "" {
			result.WriteString(delta)
			if stream != nil {
				stream(delta)
			}
		}
		return nil
	}
	if strings.HasPrefix(res.Header.Get("Content-Type"), "application/json") {
		// Some compatible servers ignore stream:true.
		data, err := io.ReadAll(io.LimitReader(body, int64(p.maxOutput)*6+(128<<10)))
		if err != nil {
			return "", errProvider
		}
		if err := accept(data); err != nil {
			return "", err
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
				return "", err
			}
			if stopped {
				break
			}
		}
		if scan.Err() != nil {
			return "", errProvider
		}
	}
	if !stopped || strings.TrimSpace(result.String()) == "" {
		return "", errIncomplete
	}
	return result.String(), nil
}
