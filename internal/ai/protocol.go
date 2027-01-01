package ai

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"net"
	"net/url"
	"os"
	"slices"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
)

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

// newProtocolProvider constructs the hardened provider adapter for protocol and baseURL.
// It returns the provider, the normalized endpoint URL, and the concrete protocol.
func newProtocolProvider(protocol ProviderProtocol, baseURL, key, keyFile string, maxOutput int, dialContext func(context.Context, string, string) (net.Conn, error)) (provider, string, ProviderProtocol) {
	resolved, endpoint := resolveProtocol(protocol, baseURL)
	switch resolved {
	case ProviderProtocolAnthropic:
		p := newAnthropic(endpoint, key, keyFile, maxOutput, dialContext)
		return p, p.endpoint, resolved
	case ProviderProtocolGemini:
		p := newGemini(endpoint, key, keyFile, maxOutput, dialContext)
		return p, p.endpoint, resolved
	case ProviderProtocolOpenRouter:
		p := newOpenAIWithRouter(endpoint, key, keyFile, maxOutput, dialContext, true)
		return p, p.endpoint, resolved
	default:
		p := newOpenAIWithRouter(endpoint, key, keyFile, maxOutput, dialContext, false)
		return p, p.endpoint, ProviderProtocolOpenAI
	}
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
		text := c
		bm.Content = &schemas.ChatMessageContent{ContentStr: &text}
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
	if be.Error != nil && tooLong([]byte(be.Error.Message)) {
		return errTooLong
	}
	if be.StatusCode != nil && *be.StatusCode >= 400 && *be.StatusCode <= 599 {
		return statusError{code: *be.StatusCode}
	}
	return errProvider
}
