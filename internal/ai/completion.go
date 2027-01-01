package ai

import (
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"maps"
)

type completionRequest struct {
	Model           string     `json:"model"`
	ReasoningEffort string     `json:"reasoning_effort,omitempty"`
	Stream          bool       `json:"stream"`
	Messages        []message  `json:"messages"`
	Tools           []toolSpec `json:"tools,omitempty"`
	// Choice is "none" when the model has to answer now. The tools stay in the request:
	// without them a provider can refuse the calls that were made before.
	Choice string `json:"tool_choice,omitempty"`

	// The rest is for complete to fill in.
	Count *countTokens `json:"stream_options,omitempty"`
	// Claude keeps nothing of a request for the next one unless it is asked to.
	Cache *cacheControl `json:"cache_control,omitempty"`
	// Session keeps the requests of a chat at the one of OpenRouter's providers that
	// has the messages before in its cache.
	Session string `json:"session_id,omitempty"`
	// CacheKey lets OpenAI and compatible endpoints route requests of a chat to the
	// machine that has the prefix in its cache.
	CacheKey string `json:"prompt_cache_key,omitempty"`

	chat string // that this belongs to
	// The one who asks can go on after a part of an answer, and can wait for a provider
	// that is gone for hours.
	parts, patient bool
	// calling hears that the model begins to call a tool, which can take a while to write.
	// No text comes after that.
	calling func()
}

type countTokens struct {
	Usage bool `json:"include_usage"`
}

type cacheControl struct {
	Type string `json:"type"`
}

// A toolSpec describes a tool to the model.
type toolSpec struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  jsontext.Value `json:"parameters"` // JSON Schema
}

func (t toolSpec) MarshalJSON() ([]byte, error) {
	type function toolSpec
	return json.Marshal(struct {
		Type     string   `json:"type"`
		Function function `json:"function"`
	}{"function", function(t)})
}

type message struct {
	Role       string     `json:"role"`
	Content    any        `json:"content,omitempty"` // string or []contentPart
	ToolCalls  []toolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
	reasoning
	view   *view  // what this message shows
	later  string // what stands here in the messages that follow, if it is something else
	dear   bool   // it cost much to get this result
	pinned bool   // structured finding or scratchpad record that survives ordinary pruning
	piece  bool   // of an answer that was cut off, which the reply has as a whole
}

// A contentPart is one of several things in a message.
type contentPart struct {
	Type     string        `json:"type"`
	Text     string        `json:"text,omitempty"`
	ImageURL *imageContent `json:"image_url,omitempty"`
}

type imageContent struct {
	URL string `json:"url"`
}

func textPart(text string) contentPart { return contentPart{Type: "text", Text: text} }

func imagePart(mime string, data []byte) contentPart {
	return contentPart{Type: "image_url", ImageURL: &imageContent{dataURL(mime, data)}}
}

func dataURL(mime string, data []byte) string {
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)
}

type toolCall struct {
	Index    *int   `json:"index,omitzero"` // only present on streamed fragments
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
	// Google signs its reasoning here.
	Extra jsontext.Value `json:"extra_content,omitzero"`
}

type completion struct {
	Content   string     `json:"content"`
	ToolCalls []toolCall `json:"tool_calls"`
	reasoning
	Used used `json:"used,omitzero"`
	// Cut is where the model reached the most that it can write at once.
	Cut cut `json:"cut,omitempty"`
	// Something of the answer came. This also holds when there is an error.
	begun bool
}

type cut string

const (
	cutText    cut = "text"
	cutCall    cut = "call"
	cutThought cut = "thought"
)

func (c completion) empty() bool {
	return c.Content == "" && len(c.ToolCalls) == 0 && c.reasoning.size() == 0
}

// A model that thinks before it calls a tool can need its thoughts back with
// the result. They return to the provider as it sent them, and nowhere else.
type reasoning struct {
	Reasoning string            `json:"reasoning_content,omitempty"`
	Details   []reasoningDetail `json:"reasoning_details,omitempty"`
}

type reasoningDetail struct {
	Type    string                    `json:"type"`
	Text    string                    `json:"text,omitempty"`
	Summary string                    `json:"summary,omitempty"`
	Rest    map[string]jsontext.Value `json:",embed"`
}

func (r *reasoning) add(part reasoning) {
	r.Reasoning += part.Reasoning
	for _, d := range part.Details {
		if n := len(r.Details); n == 0 || !r.Details[n-1].extend(d) {
			r.Details = append(r.Details, d)
		}
	}
}

// extend adds the next streamed fragment of the same block of text. The
// signature comes last and covers the whole block.
func (d *reasoningDetail) extend(next reasoningDetail) bool {
	if d.Type != next.Type || string(d.Rest["index"]) != string(next.Rest["index"]) || d.signed() || next.Text+next.Summary == "" && !next.signed() {
		return false
	}
	d.Text += next.Text
	d.Summary += next.Summary
	if d.Rest == nil {
		d.Rest = make(map[string]jsontext.Value)
	}
	maps.Copy(d.Rest, next.Rest)
	return true
}

func (d *reasoningDetail) signed() bool {
	return d.Rest["signature"].Kind() == '"'
}

func (r reasoning) size() int {
	n := len(r.Reasoning)
	for _, d := range r.Details {
		n += len(d.Text) + len(d.Summary)
		for _, value := range d.Rest {
			n += len(value)
		}
	}
	return n
}
