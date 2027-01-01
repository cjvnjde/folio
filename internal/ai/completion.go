package ai

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"maps"
	"net/http"
	"strings"
	"time"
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

type completionChunk struct {
	Choices []struct {
		Delta        completion `json:"delta"`
		Message      completion `json:"message"`
		FinishReason string     `json:"finish_reason"`
	} `json:"choices"`
	Usage jsontext.Value `json:"usage"`
	Error any            `json:"error"`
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

func (p *openAI) complete(ctx context.Context, in completionRequest, stream func(string)) (completion, error) {
	in.Stream = true
	if !p.uncount.Load() {
		in.Count = &countTokens{true}
	}
	if p.router {
		in.Session = in.chat
	} else if in.chat != "" {
		if _, skip := p.uncacheKey.Load(in.Model); !skip {
			in.CacheKey = cacheKey(in.chat)
		}
	}
	if isClaudeModel(in.Model) {
		if _, skip := p.uncached.Load(in.Model); !skip {
			in.Cache = &cacheControl{"ephemeral"}
		}
	}
	ctx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	silent := time.AfterFunc(p.silence, func() { stop(errTimeout) })
	defer silent.Stop()
	wordless := time.AfterFunc(p.wordless, func() { stop(errTimeout) })
	defer wordless.Stop()
	var res *http.Response
	var err error
	var strippedKey, strippedCache bool
	for {
		res, err = p.post(ctx, "/chat/completions", "text/event-stream", in)
		rejected, ok := errors.AsType[rejectedFieldError](err)
		if !ok {
			break
		}
		switch {
		case rejected.field == "stream_options" && in.Count != nil:
			p.uncount.Store(true)
			in.Count = nil
		case rejected.field == "prompt_cache_key" && in.CacheKey != "":
			p.uncacheKey.Store(in.Model, struct{}{})
			in.CacheKey = ""
		case rejected.field == "cache_control" && in.Cache != nil:
			p.uncached.Store(in.Model, struct{}{})
			in.Cache = nil
		case rejected.field == "" && in.CacheKey != "":
			strippedKey = true
			in.CacheKey = ""
		case rejected.field == "" && in.Cache != nil:
			strippedCache = true
			in.Cache = nil
		default:
			err = rejected.status
			goto done
		}
	}
done:
	if err == nil {
		if strippedKey {
			p.uncacheKey.Store(in.Model, struct{}{})
		}
		if strippedCache {
			p.uncached.Store(in.Model, struct{}{})
		}
	}
	var out completion
	if err == nil {
		defer res.Body.Close()
		heard := readerFunc(func(b []byte) (int, error) {
			n, err := res.Body.Read(b)
			silent.Reset(p.silence)
			return n, err
		})
		// What comes after the answer is worth only a moment.
		var begun bool
		out, err = p.readCompletion(heard, res.Header.Get("Content-Type"), listener{stream, in.calling}, func() {
			begun = true
			wordless.Reset(p.wordless)
		}, func() {
			time.AfterFunc(countingTime, func() { stop(nil) })
		})
		out.begun = begun
	}
	if err != nil && context.Cause(ctx) == errTimeout {
		err = errTimeout
	}
	return out, err
}

// The number of tokens comes after the answer. Some servers neither send it nor end
// the stream.
const countingTime = 3 * time.Second

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(b []byte) (int, error) { return f(b) }

// The most that an answer takes with all that a provider sends around its text, such as the thoughts
// of a model, the numbers of its tokens and the signs that it is still there.
const maxAnswer = 128 << 20

// An answerBody is an answer as it comes. Its end at the limit isn't that of the connection: whoever
// asks again then pays once more for an answer that is just as long.
type answerBody struct {
	r    io.Reader
	left int
	full bool // there was more
}

func (b *answerBody) Read(p []byte) (int, error) {
	if b.left == 0 {
		b.full = true
		return 0, io.EOF
	}
	n, err := b.r.Read(p[:min(len(p), b.left)])
	b.left -= n
	return n, err
}

// why is the reason for an error while it was read.
func (b *answerBody) why(err error) error {
	if err != nil && b.full {
		return errBudget
	}
	return err
}

// readCompletion reads an answer. It calls said when something of it came, and finished
// when it is whole, and only the number of tokens can follow.
func (p *openAI) readCompletion(r io.Reader, contentType string, to listener, said, finished func()) (_ completion, err error) {
	body := &answerBody{r: r, left: maxAnswer}
	defer func() { err = body.why(err) }()
	line := p.maxOutput*6 + 128<<10
	out := assembly{remaining: p.maxOutput, to: to, said: said}
	if strings.HasPrefix(contentType, "application/json") {
		// Some compatible servers ignore stream:true.
		data, err := io.ReadAll(io.LimitReader(body, int64(line)))
		if err != nil {
			return completion{}, errCut
		}
		if err := out.add(data); err != nil {
			return completion{}, err
		}
		return out.completion()
	}
	scan := bufio.NewScanner(body)
	scan.Buffer(nil, line)
	for (!out.finished || out.used == used{}) && scan.Scan() {
		data, found := bytes.CutPrefix(scan.Bytes(), []byte("data:"))
		if !found {
			continue
		}
		data = bytes.TrimSpace(data)
		if bytes.Equal(data, []byte("[DONE]")) {
			out.finished = true
			break
		}
		if out.finished {
			out.count(data)
		} else if err := out.add(data); err != nil {
			return completion{}, err
		} else if out.finished {
			finished()
		}
	}
	if !out.finished {
		if scan.Err() == bufio.ErrTooLong {
			return completion{}, errProvider
		}
		return completion{}, errCut
	}
	return out.completion()
}

// A listener hears the text of an answer as it comes, and when it ends with a call. Either
// can be nil.
type listener struct {
	text    func(string)
	calling func()
}

// An assembly puts an answer together from its chunks.
type assembly struct {
	remaining int // bytes left of the output budget
	to        listener
	said      func()
	finished  bool
	cut       bool
	text      strings.Builder
	reasoning reasoning
	calls     []*pendingCall
	latest    map[int]*pendingCall // by the index of its fragments
	used      used
}

type pendingCall struct {
	toolCall
	arguments strings.Builder // parallel calls can arrive interleaved
}

func (a *assembly) add(data []byte) error {
	var chunk completionChunk
	if json.Unmarshal(data, &chunk) != nil {
		return errProvider
	}
	if chunk.Error != nil {
		if tooLong(data) {
			return errTooLong
		}
		return reported(chunk.Error)
	}
	a.tally(chunk.Usage)
	if len(chunk.Choices) == 0 {
		return nil
	}
	if len(chunk.Choices) != 1 {
		return errIncomplete
	}
	choice := chunk.Choices[0]
	delta := choice.Delta
	if delta.empty() && a.text.Len() == 0 && len(a.calls) == 0 {
		// A complete answer in one piece. Some providers also repeat the whole
		// text here at the end of a stream.
		delta = choice.Message
	}
	if !delta.empty() {
		a.said()
	}
	a.reasoning.add(delta.reasoning)
	for i, part := range delta.ToolCalls {
		if part.Index != nil {
			i = *part.Index
		}
		if err := a.addCall(i, part); err != nil {
			return err
		}
	}
	if a.remaining -= len(delta.Content); a.remaining < 0 {
		return errBudget
	}
	if delta.Content != "" {
		a.text.WriteString(delta.Content)
		if a.to.text != nil && len(a.calls) == 0 {
			a.to.text(delta.Content)
		}
	}
	switch choice.FinishReason {
	case "":
	case "stop":
		a.finished = true
	case "tool_calls":
		if len(a.calls) == 0 {
			return errIncomplete
		}
		a.finished = true
	case "length":
		a.finished, a.cut = true, true
	case "error":
		return errProvider
	case "content_filter":
		return errBlocked
	default:
		return errIncomplete
	}
	return nil
}

// count takes the number of tokens from what follows an answer. A mistake there
// doesn't spoil the answer.
func (a *assembly) count(data []byte) {
	var chunk struct {
		Usage jsontext.Value `json:"usage"`
	}
	if json.Unmarshal(data, &chunk) == nil {
		a.tally(chunk.Usage)
	}
}

func (a *assembly) tally(raw jsontext.Value) {
	if u := tally(raw); u.Read+u.Written > 0 {
		a.used = u
	}
}

func (a *assembly) addCall(index int, part toolCall) error {
	// Models read a dozen notes in one step. The budgets of the run limit what the
	// calls and their results cost, so this only stops an answer that is broken.
	const maxCalls = 64
	if part.Type != "" && part.Type != "function" || len(part.ID) > 256 || len(part.Function.Name) > 64 {
		return errIncomplete
	}
	if a.remaining -= len(part.ID) + len(part.Type) + len(part.Function.Name) + len(part.Function.Arguments); a.remaining < 0 {
		return errBudget
	}
	call := a.latest[index]
	// Some providers give all parallel calls the same index.
	if call == nil || part.ID != "" && call.ID != "" && part.ID != call.ID {
		if len(a.calls) == maxCalls {
			return errIncomplete
		}
		call = &pendingCall{}
		if a.latest == nil {
			a.latest = make(map[int]*pendingCall)
		}
		a.latest[index] = call
		if a.calls = append(a.calls, call); len(a.calls) == 1 && a.to.calling != nil {
			a.to.calling()
		}
	}
	// Some providers repeat these with every fragment of the arguments.
	call.ID = cmp.Or(part.ID, call.ID)
	call.Function.Name = cmp.Or(part.Function.Name, call.Function.Name)
	call.arguments.WriteString(part.Function.Arguments)
	if part.Extra != nil {
		call.Extra = part.Extra
	}
	return nil
}

// completion checks that the answer is whole. The end of the stream alone does
// not say so.
func (a *assembly) completion() (completion, error) {
	out := completion{Content: a.text.String(), reasoning: a.reasoning, Used: a.used}
	if a.finished && a.cut {
		// Only the last call has no end, but the model can have meant them together.
		switch {
		case len(a.calls) > 0:
			out.Cut = cutCall
		case strings.TrimSpace(out.Content) != "":
			out.Cut = cutText
		default:
			out.Cut = cutThought
		}
		return out, nil
	}
	if !a.finished || len(a.calls) == 0 && strings.TrimSpace(out.Content) == "" {
		return completion{}, errIncomplete
	}
	ids := make(map[string]bool)
	for _, call := range a.calls {
		if call.ID == "" || call.Function.Name == "" || ids[call.ID] {
			return completion{}, errIncomplete
		}
		ids[call.ID] = true
		call.Type = "function"
		// Some providers send nothing for a call without arguments.
		call.Function.Arguments = cmp.Or(call.arguments.String(), "{}")
		out.ToolCalls = append(out.ToolCalls, call.toolCall)
	}
	return out, nil
}
