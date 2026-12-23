package ai

import (
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"folio/internal/vault"
)

func TestPageCommentsOnDemand(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Model != "other-model" || in.ReasoningEffort == nil || *in.ReasoningEffort != "high" {
			t.Errorf("lost provider settings on tool round: %+v", in)
		}
		if in.Editable == nil || in.Editable.Text != "one" || strings.Contains(in.Messages[1].Content, "private discussion") {
			t.Error("leaked comment into initial scope or changed selection")
		}
		switch len(in.Messages) {
		case 2:
			if in.Instruction == "Continue" {
				sendChunks(w, "next turn")
				return
			}
			sendTool(w, "list", "list_comments", `{}`)
		case 4:
			if in.Messages[2].Role != "assistant" || len(in.Messages[2].ToolCalls) != 1 || in.Messages[2].ToolCalls[0].ID != "list" || in.Messages[3].Role != "tool" || in.Messages[3].ToolCallID != "list" || !strings.Contains(in.Messages[3].Content, `"threadId":"passage"`) {
				t.Errorf("missing thread listing: %+v", in.Messages)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"choices":[{"message":{"content":null,"tool_calls":[
				{"id":"wrong-page","type":"function","function":{"name":"read_comment","arguments":"{\"threadId\":\"/n/other#comment-passage\"}"}},
				{"id":"read","type":"function","function":{"name":"read_comment","arguments":"{\"threadId\":\"https://folio.test/n/main#comment-passage\"}"}}
			]},"finish_reason":"tool_calls"}]}`))
		case 7:
			wrong, read := in.Messages[5], in.Messages[6]
			if wrong.ToolCallID != "wrong-page" || !strings.Contains(wrong.Content, `"error"`) || strings.Contains(wrong.Content, "private discussion") || read.ToolCallID != "read" || !strings.Contains(read.Content, "private discussion") {
				t.Errorf("incorrect page restriction: %+v", in.Messages)
			}
			sendChunks(w, "found it")
		default:
			t.Errorf("unexpected tool calls: %+v", in.Messages)
		}
	})
	thread := vault.Thread{ID: "passage", DocumentID: "main", From: 4, To: 7, Quote: "two", Status: "open", Messages: []vault.Message{{ID: "1", Author: "user", Text: "private discussion"}}}
	if _, err := store.Apply(vault.Operation{OpID: "comment", DeviceID: "test", DeviceSequence: 4, EntityID: "main", Kind: "thread", BaseRevision: 1, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
	q := snapshot("comments", "one two")
	from := 0
	q.Selection = &Selection{From: &from, To: 3, Quote: "one"}
	q.Model, q.ReasoningEffort = "other-model", "high"
	q.Prompt = "Compare this to /n/main#comment-passage"
	if delta, e := runEvents(t, mux, q); delta != "found it" || e.Reply != delta || e.Error != "" || len(e.Edits) != 0 {
		t.Fatalf("bad comment result: %q %+v", delta, e)
	}
	q.ConversationID, q.ID, q.Prompt = q.ID, "next", "Continue"
	if _, e := runEvents(t, mux, q); e.Reply != "next turn" || e.Error != "" {
		t.Fatalf("tool results persisted in conversation: %+v", e)
	}
}

func TestCommentLinksStayOnThePage(t *testing.T) {
	w := &work{RunRequest: RunRequest{DocumentID: "f57b28b8-61b5-42f3-bf0f-48a11f32b172"}}
	for ref, want := range map[string]string{
		"passage":          "passage",
		"#comment-passage": "passage",
		"/n/f57b28b8-61b5-42f3-bf0f-48a11f32b172#comment-passage":    "passage",
		"https://folio.test/n/launch-plan-4fz7ua#comment-passage":    "passage",
		"https://folio.test/n/older-name-e4fz7ua#comment-passage":    "passage",
		"https://folio.test/n/launch-plan-4fz7ub#comment-passage":    "",
		"https://folio.test/n/launch-plan#comment-passage":           "",
		"https://folio.test/x/launch-plan-4fz7ua#comment-passage":    "",
		"https://folio.test/n/launch-plan-4fz7ua#heading":            "",
		"https://folio.test/n/launch-plan-4fz7ua#comment-pas%20sage": "",
	} {
		if got := w.commentID(ref); got != want {
			t.Errorf("%s: got %q, want %q", ref, got, want)
		}
	}
}

func TestCommentToolsRespectCallLimit(t *testing.T) {
	var calls atomic.Int32
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls.Add(1)
		sendTool(w, "list", "list_comments", `{}`)
	})
	s.maxCalls = 1
	if _, e := runEvents(t, mux, snapshot("bounded", "one two")); calls.Load() != 1 || e.Error != errCalls.Error() || len(e.Edits) != 0 {
		t.Fatalf("unbounded comment lookups: %+v", e)
	}
}
