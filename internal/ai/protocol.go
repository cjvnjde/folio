package ai

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"net"
	"net/url"
	"os"
	"slices"
	"strings"

	"github.com/maximhq/bifrost/core/providers/gemini"
	providerUtils "github.com/maximhq/bifrost/core/providers/utils"
	"github.com/maximhq/bifrost/core/schemas"
)

const anthropicAPIVersion = "2023-06-01"

// ValidProviderProtocol reports whether p is empty or a supported protocol value.
func ValidProviderProtocol(p ProviderProtocol) bool {
	switch p {
	case "", ProviderProtocolAuto, ProviderProtocolOpenAI, ProviderProtocolOpenRouter, ProviderProtocolAnthropic, ProviderProtocolGemini:
		return true
	}
	return false
}

// resolveProtocol maps an optional configured protocol and endpoint URL to the
// concrete protocol and normalized base URL used on the wire.
func resolveProtocol(raw ProviderProtocol, rawURL string) (ProviderProtocol, string) {
	cleaned := strings.TrimRight(strings.TrimSpace(rawURL), "/")
	u, err := url.Parse(cleaned)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return ProviderProtocolOpenAI, ""
	}
	host := strings.ToLower(u.Hostname())
	chosen := raw
	if chosen == "" || chosen == ProviderProtocolAuto {
		switch host {
		case "openrouter.ai":
			chosen = ProviderProtocolOpenRouter
		case "api.anthropic.com":
			chosen = ProviderProtocolAnthropic
		case "generativelanguage.googleapis.com":
			chosen = ProviderProtocolGemini
		default:
			chosen = ProviderProtocolOpenAI
		}
	}
	switch chosen {
	case ProviderProtocolOpenRouter:
		if host == "openrouter.ai" && (u.Path == "" || u.Path == "/") {
			u.Path = "/api/v1"
			cleaned = strings.TrimRight(u.String(), "/")
		} else if host == "openrouter.ai" && strings.TrimRight(u.Path, "/") == "/api" {
			u.Path = "/api/v1"
			cleaned = strings.TrimRight(u.String(), "/")
		}
	case ProviderProtocolAnthropic:
		// Native Anthropic endpoints are {base}/v1/messages and {base}/v1/models.
		p := strings.TrimRight(u.Path, "/")
		if strings.HasSuffix(p, "/v1") {
			u.Path = strings.TrimSuffix(p, "/v1")
			cleaned = strings.TrimRight(u.String(), "/")
		}
	case ProviderProtocolGemini:
		// Accept bare host, /v1beta, /v1, or legacy /v1beta/openai roots.
		p := strings.TrimRight(u.Path, "/")
		p = strings.TrimSuffix(p, "/openai")
		if p == "" {
			p = "/v1beta"
		}
		u.Path = p
		cleaned = strings.TrimRight(u.String(), "/")
	}
	return chosen, cleaned
}

// newProtocolProviderOn constructs the unified Bifrost-backed provider adapter on hub.
// It returns the provider, the normalized endpoint URL, and the concrete protocol.
func newProtocolProviderOn(hub *bifrostHub, protocol ProviderProtocol, baseURL, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error)) (*bifrostProvider, string, ProviderProtocol) {
	return newBifrostProvider(hub, protocol, baseURL, key, keyFile, maxOutput, dialContext)
}

func readKey(key, keyFile string) string {
	if keyFile != "" {
		data, _ := os.ReadFile(keyFile)
		return strings.TrimSpace(string(data))
	}
	return strings.TrimSpace(key)
}

func checkCatalogEntry(key string, m AvailableModel) bool {
	if !validName(m.ID, 512) || (key != "" && m.ID == key) {
		return false
	}
	if m.Window < 0 || !validLevels(m.Levels, nil) {
		return false
	}
	if key != "" && slices.Contains(m.Levels, key) {
		return false
	}
	return true
}

func toBifrostChatRequest(prov schemas.ModelProvider, in completionRequest) (*schemas.BifrostChatRequest, error) {
	params := &schemas.ChatParameters{}
	if in.ReasoningEffort != "" {
		effort := in.ReasoningEffort
		params.Reasoning = &schemas.ChatReasoning{Effort: &effort}
	}
	if len(in.Tools) > 0 {
		tools := make([]schemas.ChatTool, 0, len(in.Tools))
		for _, t := range in.Tools {
			fn := &schemas.ChatToolFunction{Name: t.Name}
			if t.Description != "" {
				desc := t.Description
				fn.Description = &desc
			}
			if len(t.Parameters) > 0 {
				var p schemas.ToolFunctionParameters
				if err := json.Unmarshal(t.Parameters, &p); err != nil {
					return nil, errProvider
				}
				fn.Parameters = &p
			}
			tools = append(tools, schemas.ChatTool{
				Type:     schemas.ChatToolTypeFunction,
				Function: fn,
			})
		}
		params.Tools = tools
	}
	if in.Choice != "" {
		choice := in.Choice
		params.ToolChoice = &schemas.ChatToolChoice{ChatToolChoiceStr: &choice}
	}

	msgs := make([]schemas.ChatMessage, 0, len(in.Messages))
	for _, m := range in.Messages {
		bm, err := toBifrostMessage(m)
		if err != nil {
			return nil, err
		}
		msgs = append(msgs, bm)
	}
	return &schemas.BifrostChatRequest{
		Provider: prov,
		Model:    in.Model,
		Input:    msgs,
		Params:   params,
	}, nil
}

func toBifrostMessage(m message) (schemas.ChatMessage, error) {
	bm := schemas.ChatMessage{Role: schemas.ChatMessageRole(m.Role)}
	switch c := m.Content.(type) {
	case string:
		if c == "" && m.Role == "assistant" && len(m.ToolCalls) > 0 {
			bm.Content = &schemas.ChatMessageContent{}
		} else {
			text := c
			bm.Content = &schemas.ChatMessageContent{ContentStr: &text}
		}
	case []contentPart:
		blocks := make([]schemas.ChatContentBlock, 0, len(c))
		for _, part := range c {
			switch part.Type {
			case "text":
				text := part.Text
				blocks = append(blocks, schemas.ChatContentBlock{
					Type: schemas.ChatContentBlockTypeText,
					Text: &text,
				})
			case "image_url":
				if part.ImageURL != nil && part.ImageURL.URL != "" {
					blocks = append(blocks, schemas.ChatContentBlock{
						Type: schemas.ChatContentBlockTypeImage,
						ImageURLStruct: &schemas.ChatInputImage{
							URL: part.ImageURL.URL,
						},
					})
				}
			}
		}
		bm.Content = &schemas.ChatMessageContent{ContentBlocks: blocks}
	case nil:
		if m.Role == "assistant" && len(m.ToolCalls) > 0 {
			bm.Content = &schemas.ChatMessageContent{}
		} else {
			empty := ""
			bm.Content = &schemas.ChatMessageContent{ContentStr: &empty}
		}
	default:
		raw, err := json.Marshal(c)
		if err != nil {
			return schemas.ChatMessage{}, errProvider
		}
		text := string(raw)
		bm.Content = &schemas.ChatMessageContent{ContentStr: &text}
	}

	switch m.Role {
	case "tool":
		id := m.ToolCallID
		bm.ChatToolMessage = &schemas.ChatToolMessage{ToolCallID: &id}
	case "assistant":
		if len(m.ToolCalls) > 0 || m.Reasoning != "" || len(m.Details) > 0 {
			am := &schemas.ChatAssistantMessage{}
			if m.Reasoning != "" {
				r := m.Reasoning
				am.Reasoning = &r
			}
			if len(m.Details) > 0 {
				am.ReasoningDetails = toBifrostReasoning(m.Details)
			}
			if len(m.ToolCalls) > 0 {
				calls := make([]schemas.ChatAssistantMessageToolCall, 0, len(m.ToolCalls))
				for i, tc := range m.ToolCalls {
					id := tc.ID
					typ := "function"
					name := tc.Function.Name
					args := tc.Function.Arguments
					calls = append(calls, schemas.ChatAssistantMessageToolCall{
						Index: uint16(i),
						Type:  &typ,
						ID:    &id,
						Function: schemas.ChatAssistantMessageToolCallFunction{
							Name:      &name,
							Arguments: args,
						},
						ExtraContent: []byte(tc.Extra),
					})
				}
				am.ToolCalls = calls
			}
			bm.ChatAssistantMessage = am
		}
	}
	return bm, nil
}

func toBifrostReasoning(details []reasoningDetail) []schemas.ChatReasoningDetails {
	out := make([]schemas.ChatReasoningDetails, 0, len(details))
	for i, d := range details {
		bd := schemas.ChatReasoningDetails{
			Index: i,
			Type:  schemas.BifrostReasoningDetailsType(d.Type),
		}
		if idxRaw, ok := d.Rest["index"]; ok {
			var idx int
			if json.Unmarshal(idxRaw, &idx) == nil {
				bd.Index = idx
			}
		}
		if d.Text != "" {
			t := d.Text
			bd.Text = &t
		}
		if d.Summary != "" {
			s := d.Summary
			bd.Summary = &s
		}
		if raw, ok := d.Rest["id"]; ok && raw.Kind() == '"' {
			var id string
			if json.Unmarshal(raw, &id) == nil {
				bd.ID = &id
			}
		}
		if raw, ok := d.Rest["signature"]; ok && raw.Kind() == '"' {
			var sig string
			if json.Unmarshal(raw, &sig) == nil {
				bd.Signature = &sig
			}
		}
		if raw, ok := d.Rest["data"]; ok && raw.Kind() == '"' {
			var data string
			if json.Unmarshal(raw, &data) == nil {
				bd.Data = &data
			}
		}
		out = append(out, bd)
	}
	return out
}

func fromBifrostReasoning(details []schemas.ChatReasoningDetails) []reasoningDetail {
	if len(details) == 0 {
		return nil
	}
	out := make([]reasoningDetail, 0, len(details))
	for _, d := range details {
		rest := make(map[string]jsontext.Value)
		idxBytes, _ := json.Marshal(d.Index)
		rest["index"] = idxBytes
		if d.ID != nil && *d.ID != "" {
			b, _ := json.Marshal(*d.ID)
			rest["id"] = b
		}
		if d.Signature != nil && *d.Signature != "" {
			b, _ := json.Marshal(*d.Signature)
			rest["signature"] = b
		}
		if d.Data != nil && *d.Data != "" {
			b, _ := json.Marshal(*d.Data)
			rest["data"] = b
		}
		rd := reasoningDetail{
			Type: string(d.Type),
			Rest: rest,
		}
		if d.Text != nil {
			rd.Text = *d.Text
		}
		if d.Summary != nil {
			rd.Summary = *d.Summary
		}
		out = append(out, rd)
	}
	return out
}

func fromBifrostUsage(u *schemas.BifrostLLMUsage) used {
	if u == nil {
		return used{}
	}
	read, written := u.PromptTokens, u.CompletionTokens
	var cached, kept int
	if u.PromptTokensDetails != nil {
		cached = max(0, u.PromptTokensDetails.CachedReadTokens)
		kept = max(0, u.PromptTokensDetails.CachedWriteTokens)
	}
	out := used{
		Read:    max(0, read),
		Cached:  min(cached, max(0, read)),
		Written: max(0, written),
	}
	out.Kept = min(kept, out.Read-out.Cached)
	if u.Cost != nil && u.Cost.TotalCost >= 0 {
		out.Cost = u.Cost.TotalCost
		out.Billed = true
	}
	return out
}

// addNative adds a whole answer of a native protocol, or a part of one. callID takes out of the
// ID of a call what doesn't belong to it, and can be nil.
func (a *assembly) addNative(resp *schemas.BifrostChatResponse, callID func(string) string) error {
	if resp == nil {
		return nil
	}
	if u := fromBifrostUsage(resp.Usage); u.Read+u.Written > 0 {
		a.used = u
	}
	if len(resp.Choices) == 0 {
		return nil
	}
	if len(resp.Choices) != 1 {
		return errIncomplete
	}
	choice := resp.Choices[0]
	var part completion
	var thoughts []schemas.ChatReasoningDetails
	var calls []schemas.ChatAssistantMessageToolCall
	if choice.ChatStreamResponseChoice != nil && choice.ChatStreamResponseChoice.Delta != nil {
		delta := choice.ChatStreamResponseChoice.Delta
		part.Content, part.Reasoning = orEmpty(delta.Content), orEmpty(delta.Reasoning)
		thoughts, calls = delta.ReasoningDetails, delta.ToolCalls
	} else if choice.ChatNonStreamResponseChoice != nil && choice.ChatNonStreamResponseChoice.Message != nil {
		msg := choice.ChatNonStreamResponseChoice.Message
		if msg.Content != nil {
			part.Content = orEmpty(msg.Content.ContentStr)
			for _, block := range msg.Content.ContentBlocks {
				if block.Type == schemas.ChatContentBlockTypeText && msg.Content.ContentStr == nil {
					part.Content += orEmpty(block.Text)
				}
			}
		}
		if msg.ChatAssistantMessage != nil {
			part.Reasoning = orEmpty(msg.Reasoning)
			thoughts, calls = msg.ReasoningDetails, msg.ToolCalls
			for i := range calls {
				calls[i].Index = uint16(i) // Only the calls of a stream are numbered.
			}
		}
	}
	part.Details = fromBifrostReasoning(thoughts)
	for _, c := range calls {
		index := int(c.Index)
		call := toolCall{Index: &index, ID: orEmpty(c.ID), Type: orEmpty(c.Type)}
		if callID != nil {
			call.ID = callID(call.ID)
		}
		call.Function.Name, call.Function.Arguments = orEmpty(c.Function.Name), c.Function.Arguments
		if len(c.ExtraContent) > 0 {
			call.Extra = jsontext.Value(c.ExtraContent)
		}
		part.ToolCalls = append(part.ToolCalls, call)
	}
	return a.take(part, nativeFinish(orEmpty(choice.FinishReason)))
}

func orEmpty(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// nativeFinish is the reason for the end of an answer in the words of OpenAI. The library
// translates most of them, but not all.
func nativeFinish(reason string) string {
	switch reason {
	case "end_turn", "stop_sequence":
		return "stop"
	case "tool_use":
		return "tool_calls"
	case "max_tokens", "model_context_window_exceeded":
		return "length"
	case "refusal", "safety", "recitation", "blocklist", "prohibited_content", "spii":
		return "content_filter"
	}
	return reason
}

func bifrostErrToError(be *schemas.BifrostError) error {
	if be == nil {
		return nil
	}
	if be.Error != nil {
		if be.Error.Message == schemas.ErrProviderStreamTruncated || errors.Is(be.Error.Error, io.ErrUnexpectedEOF) {
			return errCut
		}
		if be.Error.Message == schemas.ErrProviderRequestTimedOut || errors.Is(be.Error.Error, context.DeadlineExceeded) {
			return errTimeout
		}
		if tooLong([]byte(be.Error.Message)) {
			return errTooLong
		}
	}
	if be.StatusCode != nil && *be.StatusCode >= 400 && *be.StatusCode <= 599 {
		return statusError{code: *be.StatusCode}
	}
	return errProvider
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

func normalizeGeminiModel(model string) string {
	return gemini.NormalizeModelName(strings.TrimPrefix(strings.TrimSpace(model), "models/"))
}

func geminiThinkingLevelsFor(lower string, thinking bool) []string {
	if !thinking {
		return []string{}
	}
	switch {
	case strings.Contains(lower, "gemini-3-pro"):
		return []string{"low", "high"}
	case strings.Contains(lower, "gemini-3.1-pro"), strings.Contains(lower, "gemini-3.7-flash"), strings.Contains(lower, "gemini-4"):
		return []string{"low", "medium", "high"}
	case schemas.IsGemini3PlusModel(lower):
		return []string{"minimal", "low", "medium", "high"}
	case strings.Contains(lower, "gemini-2.5-pro"):
		return []string{"low", "medium", "high"}
	case strings.Contains(lower, "gemini-2.5"):
		return []string{"none", "low", "medium", "high"}
	default:
		return []string{"low", "medium", "high"}
	}
}

// restoreGeminiThoughtSignatures converts Folio's short tool call IDs plus
// reasoning_details back into the _ts_-tagged IDs bifrost/core expects, so
// Gemini receives thoughtSignature on replayed functionCall parts and pairs
// tool responses with the original function name.
func restoreGeminiThoughtSignatures(msgs []schemas.ChatMessage) {
	rewritten := make(map[string]string)
	for i := range msgs {
		if msgs[i].Role == schemas.ChatMessageRoleTool && msgs[i].ChatToolMessage != nil && msgs[i].ChatToolMessage.ToolCallID != nil {
			if joined, ok := rewritten[*msgs[i].ChatToolMessage.ToolCallID]; ok {
				msgs[i].ChatToolMessage.ToolCallID = &joined
			}
			continue
		}
		am := msgs[i].ChatAssistantMessage
		if am == nil || len(am.ToolCalls) == 0 {
			continue
		}
		sigs := make(map[string]string)
		for _, rd := range am.ReasoningDetails {
			if rd.Type == schemas.BifrostReasoningDetailsTypeEncrypted && rd.ID != nil && rd.Signature != nil && *rd.Signature != "" {
				if base, ok := strings.CutPrefix(*rd.ID, "tool_call_"); ok {
					sigs[base] = *rd.Signature
				}
			}
		}
		for j := range am.ToolCalls {
			tc := &am.ToolCalls[j]
			if tc.ID == nil || strings.Contains(*tc.ID, providerUtils.ThoughtSignatureSeparator) {
				continue
			}
			sigB64, ok := sigs[*tc.ID]
			if !ok {
				continue
			}
			raw, err := base64.StdEncoding.DecodeString(sigB64)
			if err != nil || len(raw) == 0 {
				continue
			}
			joined := *tc.ID + providerUtils.ThoughtSignatureSeparator + base64.RawURLEncoding.EncodeToString(raw)
			rewritten[*tc.ID] = joined
			tc.ID = &joined
		}
	}
}

func geminiUsage(u *gemini.GenerateContentResponseUsageMetadata) used {
	return fromBifrostUsage(gemini.ConvertGeminiUsageMetadataToChatUsage(u))
}

// geminiFinishError inspects a raw Gemini response before bifrost normalizes
// abnormal finish reasons (such as MALFORMED_FUNCTION_CALL, MALFORMED_RESPONSE,
// UNEXPECTED_TOOL_CALL, or OTHER) into "stop".
func geminiFinishError(resp *gemini.GenerateContentResponse) error {
	if len(resp.Candidates) == 0 {
		if resp.PromptFeedback != nil && resp.PromptFeedback.BlockReason != "" {
			return errBlocked
		}
		return nil
	}
	if resp.Candidates[0] == nil {
		return nil
	}
	switch resp.Candidates[0].FinishReason {
	case "", gemini.FinishReasonUnspecified, gemini.FinishReasonStop, gemini.FinishReasonMaxTokens:
		return nil
	case gemini.FinishReasonSafety, gemini.FinishReasonRecitation, gemini.FinishReasonBlocklist, gemini.FinishReasonProhibitedContent, gemini.FinishReasonSPII,
		gemini.FinishReasonImageSafety, gemini.FinishReasonImageProhibitedContent, gemini.FinishReasonImageRecitation:
		return errBlocked
	default:
		return errIncomplete
	}
}

func geminiChunkError(data []byte) error {
	var env struct {
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(data, &env) != nil || env.Error == nil {
		return nil
	}
	if tooLong([]byte(env.Error.Message)) {
		return errTooLong
	}
	if env.Error.Code >= 400 && env.Error.Code <= 599 {
		return statusError{code: env.Error.Code}
	}
	return errProvider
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
