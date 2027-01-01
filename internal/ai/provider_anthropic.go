package ai

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maximhq/bifrost/core/providers/anthropic"
	"github.com/maximhq/bifrost/core/schemas"

	"folio/internal/tools"
)

const anthropicAPIVersion = "2023-06-01"

// anthropicProvider speaks the native Anthropic Messages API using bifrost/core's
// request and streaming event converters over Folio's hardened net/http client.
type anthropicProvider struct {
	endpoint string
	key      string
	client   *http.Client
	// maxOutput is Folio's response byte limit (AI_MAX_OUTPUT_BYTES).
	maxOutput int
	patience
	uncached sync.Map // models for which an Anthropic-compatible proxy rejected cache_control
}

func newAnthropic(endpoint, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error)) *anthropicProvider {
	return &anthropicProvider{
		endpoint:  endpoint,
		key:       readKey(key, keyFile),
		client:    newHardenedClient(dialContext),
		maxOutput: maxOutput,
		patience:  usualPatience,
	}
}

func (p *anthropicProvider) headers(accept string) map[string]string {
	return map[string]string{
		"x-api-key":         p.key,
		"anthropic-version": anthropicAPIVersion,
		"Accept":            accept,
	}
}

func (p *anthropicProvider) searches() bool {
	u, err := url.Parse(p.endpoint)
	return err == nil && strings.EqualFold(u.Hostname(), "api.anthropic.com")
}

func (p *anthropicProvider) searchWithOptions(ctx context.Context, model ModelChoice, query string, _ int, _, _ string) ([]tools.WebResult, used, error) {
	return (&openAI{endpoint: p.endpoint, key: p.key, client: p.client, nativeKind: "anthropic"}).searchAnthropic(ctx, model, query)
}

func (p *anthropicProvider) embed(context.Context, string, []string, embedPurpose) ([][]float32, error) {
	return nil, errors.New("Anthropic does not support embeddings.")
}

func (p *anthropicProvider) generateImage(context.Context, string, string, *picture) (picture, error) {
	return picture{}, errors.New("Anthropic does not support image generation.")
}

func (p *anthropicProvider) transcribe(context.Context, string, sound) (string, error) {
	return "", errors.New("Anthropic does not support voice transcription.")
}

func (p *anthropicProvider) listModels(ctx context.Context) ([]AvailableModel, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	var models []AvailableModel
	seen := make(map[string]bool)
	afterID := ""

	for range schemas.MaxPaginationRequests {
		u := fmt.Sprintf("%s/v1/models?limit=%d", p.endpoint, schemas.DefaultPageSize)
		if afterID != "" {
			u += "&after_id=" + url.QueryEscape(afterID)
		}
		res, err := doJSONRequest(ctx, p.client, http.MethodGet, u, "application/json", nil, p.headers("application/json"))
		if err != nil {
			if status, ok := errors.AsType[statusError](err); ok {
				return nil, fmt.Errorf("The model list returned HTTP %d. Check the provider URL and credentials.", status.code)
			}
			return nil, errors.New("Could not load models. Check the provider URL and connection.")
		}
		body := &io.LimitedReader{R: res.Body, N: (4 << 20) + 1}
		raw, readErr := io.ReadAll(body)
		res.Body.Close()
		if readErr != nil || body.N == 0 {
			return nil, errCatalog
		}
		var wire anthropic.AnthropicListModelsResponse
		if json.Unmarshal(raw, &wire) != nil {
			return nil, errCatalog
		}
		for _, item := range wire.Data {
			if len(seen) >= 4096 {
				return nil, errCatalog
			}
			m := classifyAnthropicModel(item)
			if seen[m.ID] || !checkCatalogEntry(p.key, m) {
				return nil, errCatalog
			}
			seen[m.ID] = true
			models = append(models, m)
		}
		if !wire.HasMore || wire.LastID == nil || *wire.LastID == "" || *wire.LastID == afterID {
			break
		}
		afterID = *wire.LastID
	}
	if len(models) == 0 {
		return nil, errors.New("The AI provider returned no models. Check model access for this key.")
	}
	return models, nil
}

func classifyAnthropicModel(item anthropic.AnthropicModel) AvailableModel {
	m := AvailableModel{
		ID:    item.ID,
		Chat:  true,
		Image: false,
		Voice: false,
	}
	if item.MaxInputTokens != nil && *item.MaxInputTokens > 0 {
		m.Window = *item.MaxInputTokens
	}
	if len(item.Capabilities) > 0 {
		m.Levels = parseAnthropicThinkingLevels(item.Capabilities)
	}
	return m
}

type anthropicCapSupport struct {
	Supported *bool
}

func (c *anthropicCapSupport) UnmarshalJSON(data []byte) error {
	var b bool
	if json.Unmarshal(data, &b) == nil {
		c.Supported = &b
		return nil
	}
	var obj struct {
		Supported *bool `json:"supported"`
	}
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	c.Supported = obj.Supported
	return nil
}

func (c *anthropicCapSupport) supported() bool {
	return c != nil && c.Supported != nil && *c.Supported
}

func (c *anthropicCapSupport) unsupported() bool {
	return c != nil && c.Supported != nil && !*c.Supported
}

func parseAnthropicThinkingLevels(raw []byte) []string {
	var caps struct {
		Thinking *struct {
			Supported *bool `json:"supported"`
			Types     *struct {
				Disabled     *anthropicCapSupport `json:"disabled"`
				Enabled      *anthropicCapSupport `json:"enabled"`
				Adaptive     *anthropicCapSupport `json:"adaptive"`
				BetweenTools *anthropicCapSupport `json:"between_tools"`
			} `json:"types"`
		} `json:"thinking"`
		Effort *struct {
			Supported *bool                `json:"supported"`
			Low       *anthropicCapSupport `json:"low"`
			Medium    *anthropicCapSupport `json:"medium"`
			High      *anthropicCapSupport `json:"high"`
			XHigh     *anthropicCapSupport `json:"xhigh"`
			Max       *anthropicCapSupport `json:"max"`
			Levels    []struct {
				ID string `json:"id"`
			} `json:"levels"`
			Values []string `json:"values"`
		} `json:"effort"`
	}
	if json.Unmarshal(raw, &caps) != nil {
		return nil
	}
	if caps.Thinking != nil && caps.Thinking.Supported != nil && !*caps.Thinking.Supported {
		return []string{}
	}
	canDisable := caps.Thinking == nil || caps.Thinking.Types == nil || !caps.Thinking.Types.Disabled.unsupported()
	if caps.Effort != nil && (caps.Effort.Supported == nil || *caps.Effort.Supported) {
		var levels []string
		for _, pair := range []struct {
			name string
			cap  *anthropicCapSupport
		}{
			{"low", caps.Effort.Low},
			{"medium", caps.Effort.Medium},
			{"high", caps.Effort.High},
			{"xhigh", caps.Effort.XHigh},
			{"max", caps.Effort.Max},
		} {
			if pair.cap.supported() {
				levels = append(levels, pair.name)
			}
		}
		if len(levels) == 0 {
			for _, v := range caps.Effort.Values {
				if validName(v, 64) && !slices.Contains(levels, v) {
					levels = append(levels, v)
				}
			}
			for _, l := range caps.Effort.Levels {
				if validName(l.ID, 64) && !slices.Contains(levels, l.ID) {
					levels = append(levels, l.ID)
				}
			}
		}
		if len(levels) > 0 {
			if canDisable && !slices.Contains(levels, "none") {
				levels = append([]string{"none"}, levels...)
			}
			return levels
		}
	}
	if caps.Thinking != nil && caps.Thinking.Types != nil {
		if caps.Thinking.Types.Adaptive.supported() {
			levels := []string{"low", "medium", "high", "max"}
			if canDisable {
				levels = append([]string{"none"}, levels...)
			}
			return levels
		}
		if caps.Thinking.Types.Enabled.supported() {
			levels := []string{"low", "medium", "high"}
			if canDisable {
				levels = append([]string{"none"}, levels...)
			}
			return levels
		}
		if caps.Thinking.Types.Disabled.unsupported() {
			return []string{"low", "medium", "high"}
		}
	}
	return nil
}

func (p *anthropicProvider) complete(ctx context.Context, in completionRequest, stream func(string)) (completion, error) {
	bReq, err := toBifrostChatRequest(schemas.Anthropic, in)
	if err != nil {
		return completion{}, err
	}
	// Match Folio's token budget safely without exceeding typical Claude ceilings.
	if bReq.Params != nil && bReq.Params.MaxCompletionTokens == nil {
		maxTok := min(max(p.maxOutput/tokenBytes, anthropic.AnthropicDefaultMaxTokens), 64000)
		bReq.Params.MaxCompletionTokens = &maxTok
	}
	if _, skip := p.uncached.Load(in.Model); !skip && bReq.Params != nil {
		bReq.Params.CacheControl = &schemas.CacheControl{Type: schemas.CacheControlTypeEphemeral}
	}

	bctx := schemas.NewBifrostContext(ctx, time.Time{})
	defer bctx.Cancel()
	return p.answer(ctx, p.maxOutput, listener{stream, in.calling}, func(ctx context.Context) (*http.Response, error) {
		return p.postMessages(ctx, bctx, bReq)
	}, func(a *assembly) events { return anthropicEvents(a, bctx) })
}

// postMessages leaves out cache_control when this endpoint refuses it, and remembers that.
func (p *anthropicProvider) postMessages(ctx context.Context, bctx *schemas.BifrostContext, bReq *schemas.BifrostChatRequest) (*http.Response, error) {
	strippedCache := false
	for {
		aReq, err := anthropic.ToAnthropicChatRequest(bctx, bReq)
		if err != nil || aReq == nil {
			return nil, errProvider
		}
		aReq.Stream = schemas.Ptr(true)
		payload, err := marshalCanonicalJSON(aReq)
		if err != nil {
			return nil, errProvider
		}
		res, err := doJSONRequest(ctx, p.client, http.MethodPost, p.endpoint+"/v1/messages", "text/event-stream", payload, p.headers("text/event-stream"))
		if err == nil {
			if strippedCache {
				p.uncached.Store(bReq.Model, struct{}{})
			}
			return res, nil
		}
		rejected, ok := errors.AsType[rejectedFieldError](err)
		if !ok {
			return nil, err
		}
		if rejected.field != "cache_control" && rejected.field != "" || bReq.Params == nil || bReq.Params.CacheControl == nil {
			return nil, rejected.status
		}
		strippedCache = true
		bReq.Params.CacheControl = nil
	}
}

// anthropicEvents reads the events of the Messages API.
func anthropicEvents(a *assembly, bctx *schemas.BifrostContext) events {
	state := anthropic.NewAnthropicStreamState()
	var inTokens, cacheRead, cacheWrite, outTokens int
	count := func() {
		if read := inTokens + cacheRead + cacheWrite; read+outTokens > 0 {
			a.used = used{Read: read, Cached: min(cacheRead, read), Written: outTokens}
			a.used.Kept = min(cacheWrite, read-a.used.Cached)
		}
	}
	return events{
		whole: func(data []byte) error {
			var msg anthropic.AnthropicMessageResponse
			if json.Unmarshal(data, &msg) != nil {
				return errProvider
			}
			return addNonStreamBifrost(a, msg.ToBifrostChatResponse(bctx))
		},
		event: func(data []byte) (bool, error) {
			var event anthropic.AnthropicStreamEvent
			if json.Unmarshal(data, &event) != nil {
				return false, errProvider
			}
			if event.Type == anthropic.AnthropicStreamEventTypeMessageStart && event.Message != nil && event.Message.Usage != nil {
				inTokens = event.Message.Usage.InputTokens
				cacheRead = event.Message.Usage.CacheReadInputTokens
				cacheWrite = event.Message.Usage.CacheCreationInputTokens
				outTokens = max(outTokens, event.Message.Usage.OutputTokens)
				count()
			}
			if event.Type == anthropic.AnthropicStreamEventTypeMessageDelta {
				if event.Usage != nil {
					if event.Usage.InputTokens > 0 {
						inTokens = event.Usage.InputTokens
					}
					if event.Usage.CacheReadInputTokens > 0 {
						cacheRead = event.Usage.CacheReadInputTokens
					}
					if event.Usage.CacheCreationInputTokens > 0 {
						cacheWrite = event.Usage.CacheCreationInputTokens
					}
					outTokens = max(outTokens, event.Usage.OutputTokens)
					count()
				}
				if event.Delta != nil && event.Delta.StopReason != nil {
					switch *event.Delta.StopReason {
					case anthropic.AnthropicStopReasonEndTurn, anthropic.AnthropicStopReasonStopSequence:
						a.finished = true
					case anthropic.AnthropicStopReasonToolUse:
						if len(a.calls) == 0 {
							return false, errIncomplete
						}
						a.finished = true
					case anthropic.AnthropicStopReasonMaxTokens, anthropic.AnthropicStopReasonModelContextWindowExceeded:
						a.finished, a.cut = true, true
					case anthropic.AnthropicStopReasonRefusal:
						return false, errBlocked
					default:
						return false, errIncomplete
					}
				}
				return false, nil
			}
			chunk, bifrostErr, last := event.ToBifrostChatCompletionStream(bctx, "", state)
			if bifrostErr != nil {
				return false, bifrostErrToError(bifrostErr)
			}
			return last, addBifrostChunkToAssembly(a, chunk, nil)
		},
	}
}
