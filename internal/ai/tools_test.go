package ai

import (
	"bytes"
	"encoding/json/v2"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"folio/internal/vault"
)

func TestInvalidModelSettings(t *testing.T) {
	_, _, mux := modelFixture(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("malformed settings reached provider")
	})
	for _, raw := range []string{
		`null`, `[]`, `{}`, `{"models":null,"imageModels":[]}`, `{"models":{},"imageModels":null}`,
		`{"models":{"a":"low"},"imageModels":[]}`, `{"models":{"a":[],"a":["low"]},"imageModels":[]}`,
		`{"models":{},"imageModels":[],"endpoint":"https://untrusted.invalid"}`,
	} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("PUT", "/api/ai/models", strings.NewReader(raw)))
		if w.Code != 400 {
			t.Errorf("accepted malformed model settings %s: %d", raw, w.Code)
		}
	}
}

func TestAllowedThinkingLevels(t *testing.T) {
	var calls atomic.Int32
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls.Add(1)
		if in.Model != "synthetic-model" || in.ReasoningEffort == nil || *in.ReasoningEffort != "medium" {
			t.Errorf("wrong thinking settings: %+v", in)
		}
		sendChunks(w, "answer")
	})
	data, err := json.Marshal(s.Config())
	if err != nil || !bytes.Contains(data, []byte(`"synthetic-model":["low","medium"]`)) || !bytes.Contains(data, []byte(`"fast":[]`)) {
		t.Fatalf("missing model choices: %s: %v", data, err)
	}
	q := snapshot("model", "one two")
	for _, invalid := range [][2]string{{"unknown", ""}, {"", "high"}, {"other-model", "medium"}, {"fast", "high"}, {"fast", "bogus"}} {
		q.Model, q.ReasoningEffort = invalid[0], invalid[1]
		call(t, mux, "POST", "/api/ai/runs", q, 400)
	}
	q.Model, q.ReasoningEffort = "", "medium"
	if _, e := runEvents(t, mux, q); e.Error != "" || e.Reply != "answer" || calls.Load() != 1 {
		t.Fatalf("wrong provider invocation: %+v", e)
	}
}

func TestDefaultReasoningEffort(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		effort := "unset"
		if in.ReasoningEffort != nil {
			effort = *in.ReasoningEffort
		}
		sendChunks(w, effort)
	})
	s.config.DefaultEffort = "medium"
	for _, tc := range []struct{ model, effort, want string }{
		{"", "", "medium"},
		{"synthetic-model", "", "medium"},
		{"", "low", "low"},
		{"fast", "", "unset"},
	} {
		q := snapshot("default-"+tc.model+"-"+tc.effort, "one two")
		q.Model, q.ReasoningEffort = tc.model, tc.effort
		if _, e := runEvents(t, mux, q); e.Reply != tc.want {
			t.Errorf("model %q, effort %q: got %+v, want %q", tc.model, tc.effort, e, tc.want)
		}
	}
}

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

func correctable(err error) bool {
	_, ok := errors.AsType[mistake](err)
	return ok
}

func TestModelCanCorrectItsMistakes(t *testing.T) {
	wrong := []struct{ tool, args, want string }{
		{"search_page", `{"query":"foo(?=bar)","regex":true}`, "RE2"},
		{"search_page", `{"query":"line","limit":50}`, "limit of 1 to 20"},
		{"read_page", `{"startLine":9000}`, "lines 1 to 6000"},
		{"read_note", `{"path":"/Extra.md"}`, "Note not found"},
		{"read_note", `{"path":"Extra.md","byteOffset":99}`, "byteOffset"},
		{"read_attachment", `{"path":"Missing.pdf"}`, "Attachment not found"},
		{"read_attachment", `{"path":"Backup.zip"}`, "format is not supported"},
		{"read_comment", `{"threadId":"missing"}`, "Comment not found"},
		{"web_search", `{"query":" "}`, "1 to 512"},
		{"list_tags", `[]`, "Invalid arguments"},
		{"apply_edits", `{}`, "alone"},
		{"update_vault", `{}`, "alone"},
	}
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Messages) == 2 {
			var calls []toolCall
			for i, c := range wrong {
				call := toolCall{Index: new(i % 8), ID: fmt.Sprint(i), Type: "function"}
				call.Function.Name, call.Function.Arguments = c.tool, c.args
				calls = append(calls, call)
			}
			sendCalls(w, calls[:8])
			return
		}
		sendChunks(w, "done")
	})
	addAsset(t, store, "zip", "Backup.zip", []byte("PK\x03\x04"))
	s.web.key = "synthetic"
	q := snapshot("mistakes", strings.Repeat("line\n", 6000))
	if _, e := runEvents(t, mux, q); e.Error != "" || e.Reply != "done" {
		t.Errorf("a mistake ended the run: %+v", e)
	}
	w, err := s.prepare(q)
	if err != nil {
		t.Fatal(err)
	}
	w.ctx = t.Context()
	var answer completion
	for i, c := range wrong {
		call := toolCall{ID: fmt.Sprint(i)}
		call.Function.Name, call.Function.Arguments = c.tool, c.args
		answer.ToolCalls = append(answer.ToolCalls, call)
	}
	if err := w.addResults(answer); err != nil {
		t.Fatal(err)
	}
	for i, c := range wrong {
		var result struct {
			Error string `json:"error"`
		}
		sent := w.toolHistory[i+1].Content.(string)
		if json.Unmarshal([]byte(sent), &result) != nil || !strings.Contains(result.Error, c.want) {
			t.Errorf("%s %s: %s", c.tool, c.args, sent)
		}
	}
	if len(w.in.Files) != 0 {
		t.Error("listed a file that could not be read")
	}
}

func TestToolCallWithoutArguments(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Messages) == 2 {
			sendTool(w, "tags", "list_tags")
			return
		}
		if in.Messages[2].ToolCalls[0].Function.Arguments != "{}" || !strings.Contains(in.Messages[3].Content, `"tags"`) {
			t.Errorf("unexpected tool round: %+v", in.Messages[2:])
		}
		sendChunks(w, "done")
	})
	if _, e := runEvents(t, mux, snapshot("empty", "one two")); e.Error != "" || e.Reply != "done" {
		t.Fatal(e)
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

func TestQuotedEditIsOnlyAnAnswer(t *testing.T) {
	const example = `{"reply":"Example","edits":[{"regionId":"part-1","expected":"one","replacement":"three"}]}`
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		sendChunks(w, example)
	})
	q := snapshot("example", "one two")
	q.Prompt = "Show an example of an edit payload."
	if delta, e := runEvents(t, mux, q); delta != example || e.Reply != example || len(e.Edits) != 0 {
		t.Fatalf("treated reply text as a tool call: %+v", e)
	}
}

func TestWholeSnapshotEdit(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Model != "other-model" || in.ReasoningEffort == nil || *in.ReasoningEffort != "high" {
			t.Error("lost model settings")
		}
		if in.Editable == nil || !strings.HasPrefix(in.Editable.Text, "# First") || !strings.Contains(in.Editable.Text, "# Last") {
			t.Error("small note split or excerpted")
		}
		sendTool(w, "edit", "apply_edits", `{"reply":"Renamed last section","edits":[{"regionId":"part-1","expected":"Last","replacement":"End"}]}`)
	})
	prefix := "# First\n" + strings.Repeat("\U0001f680", 1520) + "\n# "
	q := snapshot("parts", prefix+"Last\n"+strings.Repeat("b", 100))
	q.Model, q.ReasoningEffort = "other-model", "high"
	q.Prompt = "Rename Last to End"
	if delta, e := runEvents(t, mux, q); delta != "" || e.Error != "" || len(e.Edits) != 1 || e.Edits[0] != (ProposedEdit{From: 3051, To: 3055, Expected: "Last", Replacement: "End"}) {
		t.Fatalf("bad checked whole-note edit: %q %+v", delta, e)
	}
}

func TestToolArgumentsBoundedAndComplete(t *testing.T) {
	chunk := `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","type":"function","function":{"name":"apply_edits","arguments":"{}"}}]}}]}` + "\n\n"
	p := openAI{maxOutput: 512}
	if _, err := p.readCompletion(strings.NewReader(chunk), "text/event-stream", nil); err != errIncomplete {
		t.Errorf("accepted an interrupted call: %v", err)
	}
	p.maxOutput = 1
	if _, err := p.readCompletion(strings.NewReader(chunk+"data: [DONE]\n"), "text/event-stream", nil); err != errBudget {
		t.Errorf("did not charge tool output: %v", err)
	}
}
