package ai

import (
	"encoding/json/v2"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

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

	var answer completion
	for i, c := range wrong {
		call := toolCall{ID: fmt.Sprint(i)}
		call.Function.Name, call.Function.Arguments = c.tool, c.args
		answer.ToolCalls = append(answer.ToolCalls, call)
	}
	if err := w.addResults(t.Context(), answer); err != nil {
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

func TestToolsAreComplete(t *testing.T) {
	names := make(map[string]bool)
	for _, tool := range tools {
		var schema struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(tool.Parameters, &schema); err != nil || schema.Type != "object" {
			t.Errorf("%s: invalid parameters: %v", tool.Name, err)
		}
		if names[tool.Name] || tool.Description == "" || tool.activity == "" || (tool.lookup == nil) == (tool.propose == nil) {
			t.Errorf("%s: incomplete or listed twice", tool.Name)
		}
		names[tool.Name] = true
	}
}
