package ai

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/providers/anthropic"
	"github.com/maximhq/bifrost/core/providers/gemini"
	providerUtils "github.com/maximhq/bifrost/core/providers/utils"
	"github.com/maximhq/bifrost/core/schemas"
)

// quietBifrostLogger silences Bifrost's verbose operational logs so Folio keeps
// its own structured logging and clean test output.
type quietBifrostLogger struct{}

func (quietBifrostLogger) Debug(string, ...any)                   {}
func (quietBifrostLogger) Info(string, ...any)                    {}
func (quietBifrostLogger) Warn(string, ...any)                    {}
func (quietBifrostLogger) Error(string, ...any)                   {}
func (quietBifrostLogger) Fatal(string, ...any)                   {}
func (quietBifrostLogger) SetLevel(schemas.LogLevel)              {}
func (quietBifrostLogger) SetOutputType(schemas.LoggerOutputType) {}
func (quietBifrostLogger) LogHTTPRequest(schemas.LogLevel, string) schemas.LogEventBuilder {
	return schemas.NoopLogEvent
}

// bifrostHub owns one Bifrost runtime, its loopback hardened bridge, and the
// dynamic set of configured AI providers (implementing schemas.Account).
type bifrostHub struct {
	bridge *bifrostBridge
	client *bifrost.Bifrost

	mu    sync.RWMutex
	slots map[schemas.ModelProvider]*bifrostProvider
	seq   atomic.Uint64
}

func newBifrostHub() (*bifrostHub, error) {
	bridge, err := newBifrostBridge()
	if err != nil {
		return nil, err
	}
	h := &bifrostHub{
		bridge: bridge,
		slots:  make(map[schemas.ModelProvider]*bifrostProvider),
	}
	client, err := bifrost.Init(context.Background(), schemas.BifrostConfig{
		Account:         h,
		Logger:          quietBifrostLogger{},
		InitialPoolSize: 8,
	})
	if err != nil {
		bridge.Close()
		return nil, err
	}
	h.client = client
	return h, nil
}

func (h *bifrostHub) Close() {
	if h == nil {
		return
	}
	if h.client != nil {
		h.client.Shutdown()
	}
	if h.bridge != nil {
		h.bridge.Close()
	}
}

// GetConfiguredProviders implements schemas.Account.
func (h *bifrostHub) GetConfiguredProviders() ([]schemas.ModelProvider, error) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]schemas.ModelProvider, 0, len(h.slots))
	for k := range h.slots {
		out = append(out, k)
	}
	return out, nil
}

// GetKeysForProvider implements schemas.Account.
func (h *bifrostHub) GetKeysForProvider(_ context.Context, providerKey schemas.ModelProvider) ([]schemas.Key, error) {
	h.mu.RLock()
	p := h.slots[providerKey]
	h.mu.RUnlock()
	if p == nil {
		return nil, nil
	}
	if p.key == "" {
		return nil, nil
	}
	return []schemas.Key{{
		ID:     string(providerKey),
		Name:   string(providerKey),
		Value:  *schemas.NewSecretVar(p.key),
		Models: schemas.WhiteList{"*"},
		Weight: 1,
	}}, nil
}

// GetConfigForProvider implements schemas.Account.
func (h *bifrostHub) GetConfigForProvider(providerKey schemas.ModelProvider) (*schemas.ProviderConfig, error) {
	h.mu.RLock()
	p := h.slots[providerKey]
	h.mu.RUnlock()
	if p == nil {
		return nil, fmt.Errorf("unknown provider %s", providerKey)
	}
	cfg := &schemas.ProviderConfig{
		NetworkConfig: schemas.NetworkConfig{
			BaseURL:                        h.bridge.slotURL(p.slotID),
			DefaultRequestTimeoutInSeconds: 930,
			StreamIdleTimeoutInSeconds:     930,
			MaxRetries:                     0, // Folio's asking.go owns durable retries.
			KeepAliveTimeoutInSeconds:      30,
			MaxConnsPerHost:                64,
		},
		ConcurrencyAndBufferSize: schemas.ConcurrencyAndBufferSize{
			Concurrency: 16,
			BufferSize:  32,
		},
		Logger: quietBifrostLogger{},
	}
	if providerKey != schemas.OpenRouter {
		base := schemas.OpenAI
		switch p.protocol {
		case ProviderProtocolAnthropic:
			base = schemas.Anthropic
		case ProviderProtocolGemini:
			base = schemas.Gemini
		}
		cfg.CustomProviderConfig = &schemas.CustomProviderConfig{
			BaseProviderType: base,
			IsKeyLess:        p.key == "",
		}
	}
	return cfg, nil
}

func (h *bifrostHub) register(p *bifrostProvider) error {
	h.mu.Lock()
	if p.slotID == "" {
		p.slotID = "s" + strconv.FormatUint(h.seq.Add(1), 36)
	}
	// Use Bifrost's native schemas.OpenRouter provider key when available so
	// OpenRouter-specific listing and Decisions work natively; additional OpenRouter
	// entries fall back to an OpenAI-base custom provider with router=true.
	key := schemas.ModelProvider("folio_" + p.slotID)
	if p.protocol == ProviderProtocolOpenRouter {
		if existing, taken := h.slots[schemas.OpenRouter]; !taken || existing == p {
			key = schemas.OpenRouter
		}
	}
	p.bifrostKey = key
	h.slots[key] = p
	h.mu.Unlock()

	h.bridge.registerSlot(&bridgeSlot{
		id:       p.slotID,
		protocol: p.protocol,
		endpoint: p.endpoint,
		provider: p,
	})
	return h.client.UpdateProvider(key)
}

func (h *bifrostHub) unregister(p *bifrostProvider) {
	if h == nil || p == nil || p.slotID == "" {
		return
	}
	h.mu.Lock()
	if h.slots[p.bifrostKey] == p {
		delete(h.slots, p.bifrostKey)
		h.mu.Unlock()
		_ = h.client.RemoveProvider(p.bifrostKey)
	} else {
		h.mu.Unlock()
	}
	h.bridge.removeSlot(p.slotID)
}

func (p *bifrostProvider) remove() {
	if p != nil && p.hub != nil {
		p.hub.unregister(p)
	}
}

func (h *bifrostHub) syncProviders(active []*bifrostProvider) {
	if h == nil {
		return
	}
	want := make(map[*bifrostProvider]bool, len(active))
	for _, p := range active {
		want[p] = true
	}
	h.mu.Lock()
	var removeKeys []schemas.ModelProvider
	var removeSlots []string
	for k, p := range h.slots {
		if !want[p] {
			removeKeys = append(removeKeys, k)
			removeSlots = append(removeSlots, p.slotID)
			delete(h.slots, k)
		}
	}
	h.mu.Unlock()
	for _, k := range removeKeys {
		_ = h.client.RemoveProvider(k)
	}
	for _, id := range removeSlots {
		h.bridge.removeSlot(id)
	}
	for _, p := range active {
		h.mu.RLock()
		already := p.bifrostKey != "" && h.slots[p.bifrostKey] == p
		h.mu.RUnlock()
		if !already {
			_ = h.register(p)
		}
	}
}

var (
	sharedHubOnce sync.Once
	sharedHub     *bifrostHub
)

// standaloneHub returns a shared Bifrost hub for providers created outside a Service
// (such as direct protocol tests and temporary connection tests).
func standaloneHub() *bifrostHub {
	sharedHubOnce.Do(func() {
		h, err := newBifrostHub()
		if err != nil {
			panic("folio: failed to start bifrost bridge: " + err.Error())
		}
		sharedHub = h
	})
	return sharedHub
}

// bifrostProvider is Folio's unified provider backed by Bifrost for OpenAI,
// OpenRouter, Anthropic, and Google Gemini.
type bifrostProvider struct {
	hub        *bifrostHub
	slotID     string
	bifrostKey schemas.ModelProvider
	protocol   ProviderProtocol
	endpoint   string
	key        string
	client     *http.Client
	maxOutput  int
	patience
	countWait  time.Duration // wait after finish_reason for trailing usage; defaults to countingTime
	router     bool          // OpenRouter
	nativeKind string        // "", "openrouter", "openai", "gemini", "anthropic"
	local      bool          // allowlisted local host (e.g. Ollama, llama-server)
	uncount    atomic.Bool   // endpoint rejected stream_options
	uncacheKey sync.Map      // models for which endpoint rejected prompt_cache_key
	uncached   sync.Map      // models for which endpoint rejected cache_control
}

func newBifrostProvider(hub *bifrostHub, protocol ProviderProtocol, rawURL, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error)) (*bifrostProvider, string, ProviderProtocol) {
	resolved, endpoint := resolveProtocol(protocol, rawURL)
	if hub == nil {
		hub = standaloneHub()
	}
	p := &bifrostProvider{
		hub:       hub,
		protocol:  resolved,
		endpoint:  endpoint,
		key:       readKey(key, keyFile),
		client:    newHardenedClient(dialContext),
		maxOutput: maxOutput,
		patience:  usualPatience,
		countWait: countingTime,
		router:    resolved == ProviderProtocolOpenRouter,
	}
	if u, err := url.Parse(endpoint); err == nil && u.Hostname() != "" {
		switch strings.ToLower(u.Hostname()) {
		case "openrouter.ai":
			p.router = true
			p.nativeKind = "openrouter"
		case "api.openai.com":
			p.nativeKind = "openai"
		case "generativelanguage.googleapis.com":
			p.nativeKind = "gemini"
		case "api.anthropic.com":
			p.nativeKind = "anthropic"
		}
	}
	if endpoint != "" {
		_ = hub.register(p)
	}
	return p, endpoint, resolved
}

func (p *bifrostProvider) beginBifrostCtx(ctx context.Context, call *bridgeCall) (*schemas.BifrostContext, func()) {
	call.meta = logMetaFrom(ctx)
	callID, doneCall := p.hub.bridge.beginCall(call)
	bctx := schemas.NewBifrostContext(ctx, time.Time{})
	bctx.SetValue(schemas.BifrostContextKeyExtraHeaders, map[string][]string{
		bridgeHeaderID: {callID},
	})
	return bctx, func() {
		bctx.Cancel()
		doneCall()
	}
}

// sendDirect sends a direct HTTP request through this provider's hardened client
// (used for endpoints Bifrost does not implement natively, such as OpenRouter
// image generation/editing and provider-native web search).
func (p *bifrostProvider) sendDirect(ctx context.Context, r providerRequest) (*http.Response, error) {
	headers := map[string]string{}
	switch p.protocol {
	case ProviderProtocolAnthropic:
		headers["x-api-key"] = p.key
		headers["anthropic-version"] = anthropicAPIVersion
	case ProviderProtocolGemini:
		headers["x-goog-api-key"] = p.key
	default:
		if p.key != "" {
			headers["Authorization"] = "Bearer " + p.key
		}
	}
	if !strings.HasPrefix(r.url, "http://") && !strings.HasPrefix(r.url, "https://") {
		r.url = p.endpoint + r.url
	}
	return r.send(ctx, p.client, headers)
}

func (p *bifrostProvider) postDirect(ctx context.Context, path, accept string, in any) (*http.Response, error) {
	payload, err := json.Marshal(in, json.Deterministic(true))
	if err != nil {
		return nil, errProvider
	}
	return p.sendDirect(ctx, providerRequest{method: http.MethodPost, url: path, body: payload, accept: accept})
}

func (p *bifrostProvider) postFormDirect(ctx context.Context, path string, contentType string, body []byte) (*http.Response, error) {
	return p.sendDirect(ctx, providerRequest{method: http.MethodPost, url: path, body: body, contentType: contentType, accept: "application/json"})
}

func (p *bifrostProvider) classifyError(call *bridgeCall, be *schemas.BifrostError) error {
	if call != nil {
		call.mu.Lock()
		budgetExceeded := call.budgetExceeded
		streamErr := call.streamErr
		status := call.status
		wait := call.retryAfter
		errBody := call.errorBody
		hasReqBody := call.hasReqBody
		transportErr := call.transportErr
		call.mu.Unlock()

		if budgetExceeded {
			return errBudget
		}
		if streamErr != nil {
			return streamErr
		}
		if status != 0 && status != http.StatusOK && status != http.StatusCreated {
			st := statusError{code: status, wait: wait}
			if !hasReqBody || status >= 500 {
				return st
			}
			if tooLong(errBody) {
				return errTooLong
			}
			for _, field := range []string{"stream_options", "prompt_cache_key", "cache_control"} {
				if bytes.Contains(errBody, []byte(field)) {
					return rejectedFieldError{st, field}
				}
			}
			if unknownField(errBody) {
				return rejectedFieldError{st, ""}
			}
			return st
		}
		if transportErr != nil {
			if errors.Is(transportErr, context.DeadlineExceeded) {
				return errTimeout
			}
			return errProvider
		}
	}
	return bifrostErrToError(be)
}

func (p *bifrostProvider) complete(ctx context.Context, in completionRequest, stream func(string)) (completion, error) {
	if p.endpoint == "" {
		return completion{}, errProvider
	}
	if p.protocol == ProviderProtocolGemini {
		in.Model = normalizeGeminiModel(in.Model)
	}

	bReq, err := toBifrostChatRequest(p.bifrostKey, in)
	if err != nil {
		return completion{}, err
	}
	if bReq.Params == nil {
		bReq.Params = &schemas.ChatParameters{}
	}

	switch p.protocol {
	case ProviderProtocolAnthropic:
		if bReq.Params.MaxCompletionTokens == nil {
			maxTok := min(max(p.maxOutput/tokenBytes, anthropic.AnthropicDefaultMaxTokens), 64000)
			bReq.Params.MaxCompletionTokens = &maxTok
		}
		if _, skip := p.uncached.Load(in.Model); !skip {
			bReq.Params.CacheControl = &schemas.CacheControl{Type: schemas.CacheControlTypeEphemeral}
		}
	case ProviderProtocolGemini:
		// Validate inline data: URLs only (never allow remote image URLs on Gemini).
		if err := checkGeminiDataImages(bReq.Input); err != nil {
			return completion{}, err
		}
		restoreGeminiThoughtSignatures(bReq.Input)
	default:
		if p.router {
			if in.chat != "" {
				setExtraParam(bReq.Params, "session_id", in.chat)
			}
		} else if in.chat != "" {
			if _, skip := p.uncacheKey.Load(in.Model); !skip {
				setExtraParam(bReq.Params, "prompt_cache_key", cacheKey(in.chat))
			}
		}
		if isClaudeModel(in.Model) {
			if _, skip := p.uncached.Load(in.Model); !skip {
				setExtraParam(bReq.Params, "cache_control", map[string]string{"type": "ephemeral"})
			}
		}
	}

	var openaiDetails map[int][]reasoningDetail
	stripToolIndex := false
	if p.protocol == ProviderProtocolOpenAI || p.protocol == ProviderProtocolOpenRouter {
		for i, m := range in.Messages {
			if m.Role == "assistant" {
				if len(m.Details) > 0 {
					if openaiDetails == nil {
						openaiDetails = make(map[int][]reasoningDetail)
					}
					openaiDetails[i] = m.Details
				}
				if len(m.ToolCalls) > 0 {
					stripToolIndex = true
				}
			}
		}
	}

	var strippedKey, strippedCache bool
	for {
		out, err := p.completeOnce(ctx, bReq, stream, in.calling, openaiDetails, stripToolIndex)
		if err == nil {
			if strippedKey {
				p.uncacheKey.Store(in.Model, struct{}{})
			}
			if strippedCache {
				p.uncached.Store(in.Model, struct{}{})
			}
			return out, nil
		}
		rejected, ok := errors.AsType[rejectedFieldError](err)
		if !ok {
			return out, err
		}
		switch {
		case rejected.field == "stream_options" && !p.uncount.Load() && (p.protocol == ProviderProtocolOpenAI || p.protocol == ProviderProtocolOpenRouter):
			p.uncount.Store(true)
		case rejected.field == "prompt_cache_key" && hasPromptCacheKey(bReq.Params):
			p.uncacheKey.Store(in.Model, struct{}{})
			clearPromptCacheKey(bReq.Params)
		case rejected.field == "cache_control" && hasCacheControl(bReq.Params):
			p.uncached.Store(in.Model, struct{}{})
			clearCacheControl(bReq.Params)
		case rejected.field == "" && hasPromptCacheKey(bReq.Params):
			strippedKey = true
			clearPromptCacheKey(bReq.Params)
		case rejected.field == "" && hasCacheControl(bReq.Params):
			strippedCache = true
			clearCacheControl(bReq.Params)
		default:
			return completion{}, rejected.status
		}
	}
}

func setExtraParam(params *schemas.ChatParameters, key string, val any) {
	if params.ExtraParams == nil {
		params.ExtraParams = make(map[string]interface{})
	}
	params.ExtraParams[key] = val
}

func hasPromptCacheKey(params *schemas.ChatParameters) bool {
	if params == nil {
		return false
	}
	if params.PromptCacheKey != nil {
		return true
	}
	if params.ExtraParams != nil {
		_, ok := params.ExtraParams["prompt_cache_key"]
		return ok
	}
	return false
}

func clearPromptCacheKey(params *schemas.ChatParameters) {
	if params == nil {
		return
	}
	params.PromptCacheKey = nil
	if params.ExtraParams != nil {
		delete(params.ExtraParams, "prompt_cache_key")
	}
}

func hasCacheControl(params *schemas.ChatParameters) bool {
	if params == nil {
		return false
	}
	if params.CacheControl != nil {
		return true
	}
	if params.ExtraParams != nil {
		_, ok := params.ExtraParams["cache_control"]
		return ok
	}
	return false
}

func clearCacheControl(params *schemas.ChatParameters) {
	if params == nil {
		return
	}
	params.CacheControl = nil
	if params.ExtraParams != nil {
		delete(params.ExtraParams, "cache_control")
	}
}

func checkGeminiDataImages(msgs []schemas.ChatMessage) error {
	for _, m := range msgs {
		if m.Content == nil {
			continue
		}
		for _, b := range m.Content.ContentBlocks {
			if b.Type == schemas.ChatContentBlockTypeImage && b.ImageURLStruct != nil {
				if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(b.ImageURLStruct.URL)), "data:") {
					return errProvider
				}
			}
		}
	}
	return nil
}

func (p *bifrostProvider) completeOnce(parent context.Context, bReq *schemas.BifrostChatRequest, stream func(string), calling func(), openaiDetails map[int][]reasoningDetail, stripToolIndex bool) (completion, error) {
	ctx, stop := context.WithCancelCause(parent)
	defer stop(nil)

	silent := time.AfterFunc(p.silence, func() { stop(errTimeout) })
	defer silent.Stop()
	wordless := time.AfterFunc(p.wordless, func() { stop(errTimeout) })
	defer wordless.Stop()

	countWait := p.countWait
	if countWait <= 0 {
		countWait = countingTime
	}

	call := &bridgeCall{
		maxBytes:           maxAnswer,
		stripStreamOptions: p.uncount.Load(),
		openaiDetails:      openaiDetails,
		stripToolIndex:     stripToolIndex,
		countWait:          countWait,
		onActivity:         func() { silent.Reset(p.silence) },
	}
	bctx, doneCall := p.beginBifrostCtx(ctx, call)
	defer doneCall()
	if bReq.Params != nil && len(bReq.Params.ExtraParams) > 0 {
		bctx.SetValue(schemas.BifrostContextKeyPassthroughExtraParams, true)
	}

	ch, bErr := p.hub.client.ChatCompletionStreamRequest(bctx, bReq)
	if bErr != nil {
		if context.Cause(ctx) == errTimeout {
			return completion{}, errTimeout
		}
		err := p.classifyError(call, bErr)
		if errors.Is(err, errTimeout) {
			return completion{}, errProvider
		}
		return completion{}, err
	}

	var callIDClean func(string) string
	if p.protocol == ProviderProtocolGemini {
		callIDClean = providerUtils.StripThoughtSignature
	}

	return consumeBifrostStream(ctx, stop, ch, streamWatchdogs{
		maxOutput:   p.maxOutput,
		to:          listener{stream, calling},
		wordless:    wordless,
		wordlessDur: p.wordless,
		countWait:   countWait,
		protocol:    p.protocol,
		callIDClean: callIDClean,
		call:        call,
		classifyErr: p.classifyError,
	})
}

type streamWatchdogs struct {
	maxOutput   int
	to          listener
	wordless    *time.Timer
	wordlessDur time.Duration
	countWait   time.Duration
	protocol    ProviderProtocol
	callIDClean func(string) string
	call        *bridgeCall
	classifyErr func(*bridgeCall, *schemas.BifrostError) error
}

func consumeBifrostStream(ctx context.Context, stop context.CancelCauseFunc, ch <-chan *schemas.BifrostStreamChunk, cfg streamWatchdogs) (completion, error) {
	var begun bool
	var countTimer *time.Timer
	defer func() {
		if countTimer != nil {
			countTimer.Stop()
		}
	}()
	startCount := func() {
		if countTimer == nil && cfg.countWait > 0 {
			countTimer = time.AfterFunc(cfg.countWait, func() { stop(nil) })
		}
	}

	a := &assembly{
		remaining: cfg.maxOutput,
		to:        cfg.to,
		said: func() {
			begun = true
			if cfg.wordless != nil {
				cfg.wordless.Reset(cfg.wordlessDur)
			}
		},
	}

	var streamErr error
	for chunk := range ch {
		if chunk == nil || schemas.IsStreamCommitMarker(chunk) {
			continue
		}
		if chunk.BifrostError != nil {
			if a.finished {
				break
			}
			err := cfg.classifyErr(cfg.call, chunk.BifrostError)
			if errors.Is(err, errTimeout) && context.Cause(ctx) != errTimeout {
				err = errProvider
			}
			streamErr = err
			break
		}
		if chunk.BifrostChatResponse == nil {
			continue
		}
		wasFinished := a.finished
		if err := a.addNative(chunk.BifrostChatResponse, cfg.callIDClean); err != nil {
			if wasFinished {
				break
			}
			streamErr = err
			break
		}
		if a.finished && !wasFinished {
			startCount()
		}
		// If we already finished and received usage, stop reading promptly.
		if a.finished && a.used != (used{}) {
			break
		}
	}
	canceledBeforeStop := ctx.Err() != nil
	causeBeforeStop := context.Cause(ctx)
	stop(nil)
	// Drain remaining buffered chunks without blocking indefinitely.
	go func() {
		for range ch {
		}
	}()

	// Merge bridge-observed facts (Gemini bare usage chunks, safety/malformed flags,
	// OpenAI raw reasoning_details with opaque fields, budget cap, OpenAI [DONE], etc.).
	if cfg.call != nil {
		cfg.call.mu.Lock()
		budgetExceeded := cfg.call.budgetExceeded
		bridgeStreamErr := cfg.call.streamErr
		geminiUsage := cfg.call.geminiUsage
		geminiFinished := cfg.call.geminiFinished
		geminiCut := cfg.call.geminiCut
		geminiSawAnswer := cfg.call.geminiSawAnswer
		sawDone := cfg.call.sawDone
		openaiDetails := cfg.call.openaiReasoning.Details
		cfg.call.mu.Unlock()

		if len(openaiDetails) > 0 {
			a.reasoning.Details = openaiDetails
		}
		if geminiUsage.Read+geminiUsage.Written > 0 && a.used == (used{}) {
			a.used = geminiUsage
		}
		if cfg.protocol == ProviderProtocolGemini {
			if geminiFinished {
				a.finished = true
				if geminiCut {
					a.cut = true
				}
			}
			if !geminiSawAnswer && geminiUsage.Read+geminiUsage.Written > 0 {
				a.bare = true
			}
		}
		if (cfg.protocol == ProviderProtocolOpenAI || cfg.protocol == ProviderProtocolOpenRouter) && sawDone {
			a.finished = true
		}
		if budgetExceeded && streamErr == nil {
			streamErr = errBudget
		}
		if bridgeStreamErr != nil && streamErr == nil && !a.finished {
			streamErr = bridgeStreamErr
		}
	}

	if streamErr != nil {
		if causeBeforeStop == errTimeout {
			return completion{begun: begun}, errTimeout
		}
		if errors.Is(streamErr, errTimeout) {
			return completion{begun: begun}, errProvider
		}
		if errors.Is(streamErr, errCut) && !a.finished && a.bare {
			return completion{begun: begun}, errIncomplete
		}
		return completion{begun: begun}, streamErr
	}
	if causeBeforeStop == errTimeout {
		return completion{begun: begun}, errTimeout
	}
	if canceledBeforeStop && !a.finished {
		return completion{begun: begun}, errCut
	}
	if !a.finished {
		if a.bare {
			return completion{begun: begun}, errIncomplete
		}
		return completion{begun: begun}, errCut
	}
	out, err := a.completion()
	out.begun = begun
	return out, err
}

func (p *bifrostProvider) listModels(ctx context.Context) ([]AvailableModel, error) {
	if p.endpoint == "" {
		return nil, errCatalog
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	switch p.protocol {
	case ProviderProtocolAnthropic:
		return p.listAnthropicModels(ctx)
	case ProviderProtocolGemini:
		return p.listGeminiModels(ctx)
	default:
		return p.listOpenAIModels(ctx)
	}
}

func (p *bifrostProvider) listAnthropicModels(ctx context.Context) ([]AvailableModel, error) {
	var models []AvailableModel
	seen := make(map[string]bool)
	pageToken := ""
	prefix := string(p.bifrostKey) + "/"

	for range schemas.MaxPaginationRequests {
		call := &bridgeCall{maxBytes: 4 << 20, captureBody: true}
		if pageToken != "" {
			call.extraQuery = map[string]string{"after_id": pageToken}
		}
		bctx, done := p.beginBifrostCtx(ctx, call)
		req := &schemas.BifrostListModelsRequest{
			Provider:   p.bifrostKey,
			PageSize:   schemas.DefaultPageSize,
			PageToken:  pageToken,
			Unfiltered: true,
		}
		resp, bErr := p.hub.client.ListModelsRequest(bctx, req)
		done()
		if bErr != nil {
			return nil, catalogError(p.classifyError(call, bErr))
		}
		if resp == nil {
			return nil, errCatalog
		}
		for _, item := range resp.Data {
			if len(seen) >= 4096 {
				return nil, errCatalog
			}
			id := strings.TrimPrefix(item.ID, prefix)
			m := AvailableModel{ID: id, Chat: true}
			if item.MaxInputTokens != nil && *item.MaxInputTokens > 0 {
				m.Window = *item.MaxInputTokens
			}
			if len(item.ProviderExtra) > 0 {
				m.Levels = parseAnthropicThinkingLevels(item.ProviderExtra)
			}
			if seen[m.ID] || !checkCatalogEntry(p.key, m) {
				return nil, errCatalog
			}
			seen[m.ID] = true
			models = append(models, m)
		}
		nextToken := resp.NextPageToken
		if nextToken == "" {
			call.mu.Lock()
			raw := call.rawBody
			call.mu.Unlock()
			var page struct {
				HasMore bool   `json:"has_more"`
				LastID  string `json:"last_id"`
			}
			if json.Unmarshal(raw, &page) == nil && page.HasMore && page.LastID != "" {
				nextToken = page.LastID
			}
		}
		if nextToken == "" || nextToken == pageToken {
			break
		}
		pageToken = nextToken
	}
	if len(models) == 0 {
		return nil, errors.New("The AI provider returned no models. Check model access for this key.")
	}
	return models, nil
}

func (p *bifrostProvider) listGeminiModels(ctx context.Context) ([]AvailableModel, error) {
	var models []AvailableModel
	seen := make(map[string]bool)
	pageToken := ""
	prefix := string(p.bifrostKey) + "/"

	for range schemas.MaxPaginationRequests {
		call := &bridgeCall{maxBytes: 4 << 20, captureBody: true}
		if pageToken != "" {
			call.extraQuery = map[string]string{"pageToken": pageToken}
		}
		bctx, done := p.beginBifrostCtx(ctx, call)
		req := &schemas.BifrostListModelsRequest{
			Provider:   p.bifrostKey,
			PageSize:   schemas.DefaultPageSize,
			PageToken:  pageToken,
			Unfiltered: true,
		}
		resp, bErr := p.hub.client.ListModelsRequest(bctx, req)
		done()
		if bErr != nil {
			return nil, catalogError(p.classifyError(call, bErr))
		}
		if resp == nil {
			return nil, errCatalog
		}
		for _, item := range resp.Data {
			if len(seen) >= 4096 {
				return nil, errCatalog
			}
			id := strings.TrimPrefix(item.ID, prefix)
			m := classifyGeminiBifrostModel(id, item)
			if seen[m.ID] || !checkCatalogEntry(p.key, m) {
				return nil, errCatalog
			}
			seen[m.ID] = true
			models = append(models, m)
		}
		nextToken := resp.NextPageToken
		if nextToken == "" {
			call.mu.Lock()
			raw := call.rawBody
			call.mu.Unlock()
			var page struct {
				NextPageToken string `json:"nextPageToken"`
			}
			if json.Unmarshal(raw, &page) == nil && page.NextPageToken != "" {
				nextToken = page.NextPageToken
			}
		}
		if nextToken == "" || nextToken == pageToken {
			break
		}
		pageToken = nextToken
	}
	if len(models) == 0 {
		return nil, errors.New("The AI provider returned no models. Check model access for this key.")
	}
	return models, nil
}

func classifyGeminiBifrostModel(id string, item schemas.Model) AvailableModel {
	id = strings.TrimPrefix(strings.TrimSpace(id), "models/")
	lower := strings.ToLower(id)
	window := 0
	if item.MaxInputTokens != nil && *item.MaxInputTokens > 0 {
		window = *item.MaxInputTokens
	}
	m := AvailableModel{ID: id, Window: window}
	hasMethod := func(want string) bool {
		return slices.ContainsFunc(item.SupportedMethods, func(got string) bool {
			return strings.EqualFold(got, want)
		})
	}
	canGenerate := hasMethod("generateContent")
	canPredict := hasMethod("predict")
	canEmbed := hasMethod("embedContent")
	canDecide := hasMethod("createDecision") || schemas.IsGeminiDecisionModel(lower)
	thinking := item.Reasoning != nil && item.Reasoning.Supported != nil && *item.Reasoning.Supported

	switch {
	case canDecide:
		m.Decision = true
		m.Levels = []string{}
	case schemas.IsImagenModel(lower) || (canPredict && !canGenerate && strings.Contains(lower, "imagen")):
		m.Image = true
		m.Levels = []string{}
	case canEmbed || strings.Contains(lower, "embedding"):
		m.Embedding = true
		m.Levels = []string{}
	case strings.HasPrefix(lower, "aqa") ||
		strings.Contains(lower, "veo-") || strings.Contains(lower, "lyria-") ||
		strings.Contains(lower, "-tts") || strings.Contains(lower, "robotics") ||
		strings.Contains(lower, "native-audio") || strings.Contains(lower, "live-"):
		m.Levels = []string{}
	case canGenerate && strings.Contains(lower, "image"):
		m.Image = true
		m.Levels = []string{}
	case canGenerate:
		m.Chat = true
		m.Voice = strings.HasPrefix(lower, "gemini-")
		m.Levels = geminiThinkingLevelsFor(lower, thinking)
	default:
		m.Levels = []string{}
	}
	return m
}

func (p *bifrostProvider) listOpenAIModels(ctx context.Context) ([]AvailableModel, error) {
	// Fetch main /models catalog through Bifrost while capturing the raw JSON body
	// so OpenAI-compatible capability hints (reasoning_efforts, capabilities, pricing)
	// are preserved even when Bifrost's OpenAI struct omits custom fields.
	call := &bridgeCall{maxBytes: 4 << 20, captureBody: true}
	bctx, done := p.beginBifrostCtx(ctx, call)
	req := &schemas.BifrostListModelsRequest{
		Provider:   p.bifrostKey,
		Unfiltered: true,
	}
	_, bErr := p.hub.client.ListModelsRequest(bctx, req)
	done()
	if bErr != nil {
		return nil, catalogError(p.classifyError(call, bErr))
	}

	// OpenRouter's Bifrost ListModels makes supplemental requests after /v1/models,
	// so for OpenRouter fetch /models directly if rawBody was overwritten by a
	// supplemental list; otherwise parse rawBody directly.
	var models []AvailableModel
	var err error
	if p.router {
		models, err = p.modelsAt(ctx, "/models")
	} else {
		call.mu.Lock()
		raw := call.rawBody
		call.mu.Unlock()
		models, err = parseOpenAICatalogBody(p.key, raw)
	}
	if err != nil {
		return nil, err
	}

	if images, err := p.modelsAt(ctx, "/images/models"); err == nil {
		models = able(models, images, func(m *AvailableModel) *bool { return &m.Image })
	} else if p.router {
		return nil, err
	}
	if voices, err := p.modelsAt(ctx, "/audio/transcriptions/models"); err == nil {
		models = able(models, voices, func(m *AvailableModel) *bool { return &m.Voice })
	} else if p.router {
		return nil, err
	} else {
		for i := range models {
			models[i].Voice = true
		}
	}
	if p.router {
		if embeds, err := p.modelsAt(ctx, "/embeddings/models"); err == nil {
			models = able(models, embeds, func(m *AvailableModel) *bool { return &m.Embedding })
		}
		if decs, err := p.modelsAt(ctx, "/models?output_modalities=decisions"); err == nil {
			decs = slices.DeleteFunc(decs, func(m AvailableModel) bool { return !m.Decision })
			if len(decs) > 0 {
				models = addAbility(models, decs, func(m *AvailableModel) *bool { return &m.Decision })
			}
		}
	} else {
		for i := range models {
			models[i].Embedding = true
		}
	}
	return models, nil
}

func (p *bifrostProvider) modelsAt(ctx context.Context, path string) ([]AvailableModel, error) {
	res, err := p.sendDirect(ctx, providerRequest{method: http.MethodGet, url: path, accept: "application/json"})
	if err != nil {
		return nil, catalogError(err)
	}
	defer res.Body.Close()
	lr := &io.LimitedReader{R: res.Body, N: (4 << 20) + 1}
	body, err := io.ReadAll(lr)
	if err != nil || lr.N == 0 {
		return nil, errCatalog
	}
	return parseOpenAICatalogBody(p.key, body)
}

func parseOpenAICatalogBody(key string, raw []byte) ([]AvailableModel, error) {
	var out struct {
		Data  []AvailableModel `json:"data"`
		Error *struct{}        `json:"error"`
	}
	seen := make(map[string]bool)
	entries := json.UnmarshalFunc(func(item []byte, dst *AvailableModel) error {
		if len(seen) >= 4096 {
			return errCatalog
		}
		m, err := parseModel(item)
		if err != nil || seen[m.ID] || (key != "" && (m.ID == key || slices.Contains(m.Levels, key))) {
			return errCatalog
		}
		seen[m.ID] = true
		*dst = m
		return nil
	})
	if json.Unmarshal(raw, &out, json.WithUnmarshalers(entries)) != nil || out.Error != nil || out.Data == nil {
		return nil, errCatalog
	}
	if len(out.Data) == 0 {
		return nil, errors.New("The AI provider returned no models. Check model access for this key.")
	}
	return out.Data, nil
}

func (p *bifrostProvider) embed(ctx context.Context, model string, inputs []string, purpose embedPurpose) ([][]float32, error) {
	if len(inputs) == 0 {
		return nil, nil
	}
	if p.protocol == ProviderProtocolAnthropic {
		return nil, errors.New("Anthropic does not support embeddings.")
	}
	if p.endpoint == "" {
		return nil, errProvider
	}
	ctx, cancel := context.WithTimeout(ctx, embedTimeout)
	defer cancel()

	if p.protocol == ProviderProtocolGemini {
		model = normalizeGeminiModel(model)
	}
	items := make([]schemas.EmbeddingInputItem, len(inputs))
	for i, text := range inputs {
		t := text
		items[i] = schemas.EmbeddingInputItem{
			Content: schemas.EmbeddingContent{{
				Type: schemas.EmbeddingContentPartTypeText,
				Text: &t,
			}},
		}
	}
	var params *schemas.EmbeddingParameters
	if p.protocol == ProviderProtocolGemini {
		taskType := "RETRIEVAL_DOCUMENT"
		if purpose == embedQuery {
			taskType = "RETRIEVAL_QUERY"
		}
		params = &schemas.EmbeddingParameters{TaskType: &taskType}
	}
	call := &bridgeCall{
		maxBytes:         16 << 20,
		ensureInputArray: p.protocol == ProviderProtocolOpenAI || p.protocol == ProviderProtocolOpenRouter,
	}
	bctx, done := p.beginBifrostCtx(ctx, call)
	defer done()

	resp, bErr := p.hub.client.EmbeddingRequest(bctx, &schemas.BifrostEmbeddingRequest{
		Provider: p.bifrostKey,
		Model:    model,
		Input:    items,
		Params:   params,
	})
	if bErr != nil {
		return nil, p.classifyError(call, bErr)
	}
	if resp == nil || len(resp.Data) != len(inputs) {
		return nil, errors.New("embedding response length mismatch")
	}
	data := slices.Clone(resp.Data)
	slices.SortFunc(data, func(a, b schemas.EmbeddingData) int {
		return cmp.Compare(a.Index, b.Index)
	})

	out := make([][]float32, len(inputs))
	dims := 0
	for i, item := range data {
		arr := item.Embedding.EmbeddingArray
		if len(arr) == 0 || (dims > 0 && len(arr) != dims) {
			return nil, errors.New("invalid embedding dimensions")
		}
		dims = len(arr)
		f32 := make([]float32, len(arr))
		for j, v := range arr {
			f32[j] = float32(v)
		}
		vec, ok := normalizeVec(f32)
		if !ok {
			return nil, errors.New("invalid embedding vector")
		}
		out[i] = vec
	}
	return out, nil
}

func (p *bifrostProvider) generateImage(ctx context.Context, model, prompt string, source *picture) (picture, error) {
	if p.protocol == ProviderProtocolAnthropic {
		return picture{}, errors.New("Anthropic does not support image generation.")
	}
	if p.endpoint == "" {
		return picture{}, errProvider
	}
	if p.protocol == ProviderProtocolGemini {
		model = normalizeGeminiModel(model)
		if source != nil && schemas.IsImagenModel(model) {
			return picture{}, errors.New("Imagen models do not support editing images here. Choose a Gemini image model instead.")
		}
		return p.generateImageBifrost(ctx, model, prompt, source)
	}
	if p.protocol == ProviderProtocolOpenRouter {
		// Bifrost's OpenRouterProvider does not implement ImageGeneration/ImageEdit yet.
		return p.generateImageDirect(ctx, model, prompt, source)
	}
	return p.generateImageOpenAI(ctx, model, prompt, source)
}

func (p *bifrostProvider) generateImageBifrost(ctx context.Context, model, prompt string, source *picture) (picture, error) {
	call := &bridgeCall{maxBytes: 24 << 20, captureBody: true}
	bctx, done := p.beginBifrostCtx(ctx, call)
	defer done()

	var resp *schemas.BifrostImageGenerationResponse
	var bErr *schemas.BifrostError
	if source != nil {
		resp, bErr = p.hub.client.ImageEditRequest(bctx, &schemas.BifrostImageEditRequest{
			Provider: p.bifrostKey,
			Model:    model,
			Input: &schemas.ImageEditInput{
				Prompt: prompt,
				Images: []schemas.ImageInput{{Image: source.data}},
			},
		})
	} else {
		resp, bErr = p.hub.client.ImageGenerationRequest(bctx, &schemas.BifrostImageGenerationRequest{
			Provider: p.bifrostKey,
			Model:    model,
			Input:    &schemas.ImageGenerationInput{Prompt: prompt},
		})
	}
	if bErr != nil {
		err := p.classifyError(call, bErr)
		if source != nil {
			return picture{}, fmt.Errorf("Image edit failed. Check that the provider and model can edit images. %w", err)
		}
		return picture{}, err
	}
	// Check Gemini safety blocks on raw response body too.
	if p.protocol == ProviderProtocolGemini {
		call.mu.Lock()
		raw := call.rawBody
		call.mu.Unlock()
		var gResp gemini.GenerateContentResponse
		if len(raw) > 0 && json.Unmarshal(raw, &gResp) == nil && geminiFinishError(&gResp) == errBlocked {
			return picture{}, errBlocked
		}
	}
	return decodeBifrostImage(resp, source)
}

func (p *bifrostProvider) generateImageOpenAI(ctx context.Context, model, prompt string, source *picture) (picture, error) {
	if source != nil {
		// Use direct OpenAI /images/edits with generic "source.<ext>" filename and exact
		// Content-Type, plus OpenRouter/proxy 404 fallback to POST /images input_references.
		return p.generateImageDirect(ctx, model, prompt, source)
	}
	call := &bridgeCall{maxBytes: 24 << 20, captureBody: true}
	bctx, done := p.beginBifrostCtx(ctx, call)
	defer done()
	resp, bErr := p.hub.client.ImageGenerationRequest(bctx, &schemas.BifrostImageGenerationRequest{
		Provider: p.bifrostKey,
		Model:    model,
		Input:    &schemas.ImageGenerationInput{Prompt: prompt},
	})
	if bErr != nil {
		return picture{}, p.classifyError(call, bErr)
	}
	// Ensure no top-level error object snuck through on HTTP 200.
	call.mu.Lock()
	raw := call.rawBody
	call.mu.Unlock()
	if hasJSONError(raw) {
		return picture{}, errImage
	}
	pic, err := decodeBifrostImage(resp, nil)
	if err != nil {
		return picture{}, err
	}
	// Parse usage including OpenRouter cost if present.
	var env struct {
		Usage jsontext.Value `json:"usage"`
	}
	if json.Unmarshal(raw, &env) == nil && len(env.Usage) > 0 {
		pic.used = tally(env.Usage)
	}
	return pic, nil
}

func decodeBifrostImage(resp *schemas.BifrostImageGenerationResponse, source *picture) (picture, error) {
	if resp == nil || len(resp.Data) == 0 || resp.Data[0].B64JSON == "" {
		return picture{}, errImage
	}
	imgBytes, err := base64.StdEncoding.DecodeString(resp.Data[0].B64JSON)
	if err != nil || len(imgBytes) == 0 || len(imgBytes) > maxImageBytes {
		return picture{}, errImage
	}
	if source != nil && bytes.Equal(source.data, imgBytes) {
		return picture{}, errors.New("The image model returned the original file unchanged. Try another instruction or image model.")
	}
	result, ok := parsePicture(imgBytes)
	if !ok {
		return picture{}, errImage
	}
	if resp.Usage != nil {
		result.used = used{
			Read:    max(0, resp.Usage.InputTokens),
			Written: max(0, resp.Usage.OutputTokens),
		}
	}
	return result, nil
}

func hasJSONError(raw []byte) bool {
	if len(raw) == 0 {
		return false
	}
	var env struct {
		Error *struct{} `json:"error"`
	}
	return json.Unmarshal(raw, &env) == nil && env.Error != nil
}

func (p *bifrostProvider) transcribe(ctx context.Context, model string, audio sound) (string, error) {
	if p.protocol == ProviderProtocolAnthropic {
		return "", errors.New("Anthropic does not support voice transcription.")
	}
	if p.endpoint == "" {
		return "", errProvider
	}
	if p.protocol == ProviderProtocolGemini {
		model = normalizeGeminiModel(model)
		return p.transcribeGemini(ctx, model, audio)
	}
	return p.transcribeOpenAI(ctx, model, audio)
}

func (p *bifrostProvider) transcribeGemini(ctx context.Context, model string, audio sound) (string, error) {
	call := &bridgeCall{maxBytes: 4 << 20, captureBody: true}
	bctx, done := p.beginBifrostCtx(ctx, call)
	defer done()

	// Build request via Bifrost's Gemini converter and ensure Folio's validated audio MIME type.
	gReq := gemini.ToGeminiTranscriptionRequest(&schemas.BifrostTranscriptionRequest{
		Provider: p.bifrostKey,
		Model:    model,
		Input:    &schemas.TranscriptionInput{File: audio.data, Filename: "audio." + audio.format},
	})
	if gReq == nil {
		return "", errProvider
	}
	if mime := soundTypes[audio.format]; mime != "" {
		for _, c := range gReq.Contents {
			for _, part := range c.Parts {
				if part != nil && part.InlineData != nil {
					part.InlineData.MIMEType = mime
				}
			}
		}
	}
	rawBody, err := marshalCanonicalJSON(gReq)
	if err != nil {
		return "", errProvider
	}
	bctx.SetValue(schemas.BifrostContextKeyUseRawRequestBody, true)
	resp, bErr := p.hub.client.TranscriptionRequest(bctx, &schemas.BifrostTranscriptionRequest{
		Provider:       p.bifrostKey,
		Model:          model,
		Input:          &schemas.TranscriptionInput{File: audio.data, Filename: "audio." + audio.format},
		RawRequestBody: rawBody,
	})
	if bErr != nil {
		call.mu.Lock()
		status := call.status
		call.mu.Unlock()
		if status == http.StatusOK || status == http.StatusCreated {
			return "", errTranscript
		}
		cErr := p.classifyError(call, bErr)
		if refused(cErr, http.StatusBadRequest) {
			return "", errRefused
		}
		return "", cErr
	}
	call.mu.Lock()
	raw := call.rawBody
	call.mu.Unlock()
	var gResp gemini.GenerateContentResponse
	if len(raw) > 0 && json.Unmarshal(raw, &gResp) == nil && geminiFinishError(&gResp) == errBlocked {
		return "", errBlocked
	}
	if resp == nil {
		return "", errTranscript
	}
	return strings.TrimSpace(strings.ReplaceAll(resp.Text, "\x00", "")), nil
}

func (p *bifrostProvider) transcribeOpenAI(ctx context.Context, model string, audio sound) (string, error) {
	// Route through Bifrost's TranscriptionRequest while capturing the raw JSON body
	// so missing "text" or HTTP 200 {"error":...} responses are caught strictly.
	call := &bridgeCall{
		maxBytes:         4 << 20,
		captureBody:      true,
		audioContentType: soundTypes[audio.format],
	}
	bctx, done := p.beginBifrostCtx(ctx, call)
	defer done()

	respFmt := "json"
	resp, bErr := p.hub.client.TranscriptionRequest(bctx, &schemas.BifrostTranscriptionRequest{
		Provider: p.bifrostKey,
		Model:    model,
		Input: &schemas.TranscriptionInput{
			File:     audio.data,
			Filename: "audio." + audio.format,
		},
		Params: &schemas.TranscriptionParameters{
			ResponseFormat: &respFmt,
		},
	})
	if bErr != nil {
		call.mu.Lock()
		status := call.status
		call.mu.Unlock()
		if status == http.StatusOK || status == http.StatusCreated {
			return "", errTranscript
		}
		cErr := p.classifyError(call, bErr)
		if errors.Is(cErr, errBudget) {
			return "", errTranscript
		}
		if refused(cErr, http.StatusBadRequest) {
			return "", errRefused
		}
		return "", cErr
	}
	call.mu.Lock()
	raw := call.rawBody
	call.mu.Unlock()
	var out struct {
		Text  *string   `json:"text"`
		Error *struct{} `json:"error"`
	}
	if json.Unmarshal(raw, &out) != nil || out.Error != nil || out.Text == nil {
		return "", errTranscript
	}
	if resp == nil {
		return "", errTranscript
	}
	return strings.TrimSpace(strings.ReplaceAll(*out.Text, "\x00", "")), nil
}

// decide evaluates a closed-set Decisions request through Bifrost, either natively on
// the provider's Decisions endpoint or emulated through Bifrost's Responses/tool-calling
// path when emulate is true (or when a provider does not serve Decisions natively).
func (p *bifrostProvider) decide(ctx context.Context, req *schemas.BifrostDecisionRequest, emulate bool) (*schemas.BifrostDecisionResponse, used, error) {
	if p.endpoint == "" {
		return nil, used{}, errProvider
	}
	r := *req
	r.Provider = p.bifrostKey
	if p.protocol == ProviderProtocolGemini {
		r.Model = normalizeGeminiModel(r.Model)
	}

	run := func(useEmulation bool) (*schemas.BifrostDecisionResponse, *bridgeCall, *schemas.BifrostError) {
		call := &bridgeCall{maxBytes: 4 << 20, captureBody: true}
		bctx, done := p.beginBifrostCtx(ctx, call)
		defer done()
		if useEmulation {
			bctx.SetValue(schemas.BifrostContextKeyChangeRequestType, schemas.ResponsesRequest)
		}
		resp, bErr := p.hub.client.DecisionRequest(bctx, &r)
		return resp, call, bErr
	}

	resp, call, bErr := run(emulate)
	if bErr != nil && !emulate && isUnsupportedDecisionErr(bErr) {
		resp, call, bErr = run(true)
	}
	if bErr != nil {
		return nil, used{}, p.classifyError(call, bErr)
	}
	if resp == nil {
		return nil, used{}, errProvider
	}
	u := fromBifrostUsage(resp.Usage)
	if !u.Billed && call != nil {
		call.mu.Lock()
		raw := call.rawBody
		call.mu.Unlock()
		var env struct {
			Usage jsontext.Value `json:"usage"`
		}
		if len(raw) > 0 && json.Unmarshal(raw, &env) == nil && len(env.Usage) > 0 {
			if rawUsed := tally(env.Usage); rawUsed.Billed {
				u.Cost = rawUsed.Cost
				u.Billed = true
			}
			if u.Read == 0 && u.Written == 0 {
				u = tally(env.Usage)
			}
		}
	}
	return resp, u, nil
}

func isUnsupportedDecisionErr(be *schemas.BifrostError) bool {
	if be == nil || be.Error == nil {
		return false
	}
	if be.Error.Code != nil && *be.Error.Code == "unsupported_operation" {
		return true
	}
	msg := strings.ToLower(be.Error.Message)
	return strings.Contains(msg, "not supported") || strings.Contains(msg, "unsupported")
}
