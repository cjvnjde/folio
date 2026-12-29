package ai

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestToolArgumentsBoundedAndComplete(t *testing.T) {
	chunk := `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","type":"function","function":{"name":"apply_edits","arguments":"{}"}}]}}]}` + "\n\n"
	p := openAI{maxOutput: 512}
	if _, err := p.readCompletion(strings.NewReader(chunk), "text/event-stream", listener{}, func() {}, func() {}); err != errCut {
		t.Errorf("accepted an interrupted call: %v", err)
	}
	p.maxOutput = 1
	if _, err := p.readCompletion(strings.NewReader(chunk+"data: [DONE]\n"), "text/event-stream", listener{}, func() {}, func() {}); err != errBudget {
		t.Errorf("did not charge tool output: %v", err)
	}
}

func TestManyNotesInOneStep(t *testing.T) {
	calls := func(n int) (completion, error) {
		var b strings.Builder
		for i := range n {
			fmt.Fprintf(&b, `data: {"choices":[{"delta":{"tool_calls":[{"index":%d,"id":"call-%d","type":"function","function":{"name":"read","arguments":"{}"}}]}}]}`+"\n\n", i, i)
		}
		b.WriteString(`data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}` + "\n\n")
		p := openAI{maxOutput: 64 << 10}
		return p.readCompletion(strings.NewReader(b.String()), "text/event-stream", listener{}, func() {}, func() {})
	}
	if out, err := calls(20); err != nil || len(out.ToolCalls) != 20 || out.ToolCalls[19].ID != "call-19" {
		t.Errorf("got %d calls, %v", len(out.ToolCalls), err)
	}
	if _, err := calls(1000); err != errIncomplete {
		t.Errorf("accepted an answer without an end: %v", err)
	}
}

func TestCompletionFromDifferentProviders(t *testing.T) {
	const end = `{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}`
	for _, tc := range []struct {
		name   string
		chunks []string
		want   string
	}{
		{"interleaved calls", []string{
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"read_note","arguments":"{\"pa"}},{"index":1,"id":"b","type":"function","function":{"name":"list_tags","arguments":""}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"{}"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\":1}"}}]}}]}`, end,
		}, `a read_note {"path":1}, b list_tags {}`},
		{"the same index for every call", []string{
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"list_tags","arguments":"{}"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"b","type":"function","function":{"name":"read_note","arguments":"{\"path\":"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]}}]}`, end,
		}, `a list_tags {}, b read_note {"path":1}`},
		{"ID and name in every fragment", []string{
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"list_tags","arguments":"{"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"list_tags","arguments":"}"}}]}}]}`, end,
		}, `a list_tags {}`},
		{"the whole text again at the end", []string{
			`{"choices":[{"delta":{"content":"Hel"},"message":{"content":"Hel"}}]}`,
			`{"choices":[{"delta":{"content":"lo"},"message":{"content":"Hello"}}]}`,
			`{"choices":[{"delta":{"content":""},"message":{"content":"Hello"},"finish_reason":"stop"}]}`,
		}, `Hello`},
		{"one chunk with the whole message", []string{
			`{"choices":[{"message":{"content":"Hello"},"finish_reason":"stop"}]}`,
		}, `Hello`},
	} {
		p := openAI{maxOutput: 4096}
		var streamed strings.Builder
		out, err := p.readCompletion(strings.NewReader("data: "+strings.Join(tc.chunks, "\n\ndata: ")+"\n\n"), "text/event-stream", listener{text: func(s string) { streamed.WriteString(s) }}, func() {}, func() {})
		got := []string{}
		for _, call := range out.ToolCalls {
			got = append(got, call.ID+" "+call.Function.Name+" "+call.Function.Arguments)
		}
		if out.Content != "" {
			got = append(got, out.Content)
		}
		if err != nil || strings.Join(got, ", ") != tc.want || streamed.String() != out.Content {
			t.Errorf("%s: %q %v", tc.name, got, err)
		}
	}
}

func TestReasoningReturnsWithToolResults(t *testing.T) {
	_, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []map[string]any `json:"messages"`
		}
		if err := json.UnmarshalRead(r.Body, &request); err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(request.Messages) == 2 {
			io.WriteString(w, `data: {"choices":[{"delta":{"reasoning_content":"Look ","reasoning_details":[{"type":"reasoning.text","index":0,"text":"Look ","format":"x"}]}}]}

data: {"choices":[{"delta":{"reasoning_content":"it up","reasoning_details":[{"type":"reasoning.text","index":0,"text":"it up"}]}}]}

data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","index":0,"signature":"abc"},{"type":"reasoning.encrypted","index":1,"data":"one"},{"type":"reasoning.encrypted","index":1,"data":"two"}]}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"list_tags","arguments":"{}"},"extra_content":{"google":{"thought_signature":"def"}}}]},"finish_reason":"tool_calls"}]}

`)
			return
		}
		var want map[string]any
		if err := json.Unmarshal([]byte(`{
			"role":"assistant",
			"reasoning_content":"Look it up",
			"reasoning_details":[
				{"type":"reasoning.text","index":0,"text":"Look it up","format":"x","signature":"abc"},
				{"type":"reasoning.encrypted","index":1,"data":"one"},
				{"type":"reasoning.encrypted","index":1,"data":"two"}],
			"tool_calls":[{"id":"a","type":"function","function":{"name":"list_tags","arguments":"{}"},"extra_content":{"google":{"thought_signature":"def"}}}]
		}`), &want); err != nil {
			t.Error(err)
		}
		if !reflect.DeepEqual(request.Messages[2], want) {
			t.Errorf("sent back %v", request.Messages[2])
		}
		sendChunks(w, "done")
	})
	if stream, e := runEvents(t, mux, snapshot("thinking", "one two")); e.Error != "" || stream != "done" {
		t.Fatalf("%q %+v", stream, e)
	}
}

func TestLongAnswerIsNotCutOff(t *testing.T) {
	p := newProvider(settingsFor("https://provider.example"))
	synctest.Test(t, func(t *testing.T) {
		body, answer := io.Pipe()
		p.client.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			context.AfterFunc(r.Context(), func() { body.CloseWithError(r.Context().Err()) })
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: body, Request: r}, nil
		})
		go func() {
			for range 4 {
				time.Sleep(2 * time.Minute)
				io.WriteString(answer, `data: {"choices":[{"delta":{"content":"a"}}]}`+"\n\n")
			}
			io.WriteString(answer, "data: [DONE]\n\n")
		}()
		if out, err := p.complete(t.Context(), completionRequest{}, nil); err != nil || out.Content != "aaaa" {
			t.Errorf("%q, %v", out.Content, err)
		}
	})
}
