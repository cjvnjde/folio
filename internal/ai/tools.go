package ai

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"net/url"
	"strings"

	"folio/internal/vault"
)

var applyEdits = jsontext.Value(`{
  "type":"function", "function":{
    "name":"apply_edits",
    "description":"Edit the selected passage or page. Call alone, once for the current editable region, to start an atomic edit across ALL parts. Return an empty edits array if this part needs no change. The editor applies validated edits automatically. Include a brief Markdown summary in reply.",
    "parameters":{
      "type":"object", "additionalProperties":false, "required":["reply","edits"],
      "properties":{
        "reply":{"type":"string"},
        "edits":{"type":"array","items":{
          "type":"object", "additionalProperties":false, "required":["regionId","expected","replacement"],
          "properties":{
            "regionId":{"type":"string","description":"Copy editable.regionId exactly."},
            "expected":{"type":"string","description":"Exact unique substring of editable.text, including whitespace and line endings. Include adjacent words to disambiguate or insert. Empty only for an empty region."},
            "replacement":{"type":"string","description":"New Markdown replacing expected, or empty to delete."}
          }
        }}
      }
    }
  }
}`)

var listComments = jsontext.Value(`{
  "type":"function", "function":{
    "name":"list_comments",
    "description":"List comment threads anywhere on this page, including outside a selection. Returns IDs, status, passage and latest message previews. Pass next as arguments for the next page.",
    "parameters":{"type":"object","additionalProperties":false,"properties":{"offset":{"type":"integer","minimum":0}}}
  }
}`)

var readComment = jsontext.Value(`{
  "type":"function", "function":{
    "name":"read_comment",
    "description":"Read a comment thread from this page by ID or copied link. Pass next as arguments for more messages.",
    "parameters":{
      "type":"object","additionalProperties":false,"required":["threadId"],
      "properties":{
        "threadId":{"type":"string","description":"Thread ID or the full link containing /n/<page>#comment-<threadId>."},
        "offset":{"type":"integer","minimum":0},"byteOffset":{"type":"integer","minimum":0}
      }
    }
  }
}`)

var (
	errTool  = errors.New("The AI requested an invalid or unavailable tool. Nothing was applied.")
	errCalls = errors.New("This request exceeds the AI call or context budget. Select a smaller passage or use fewer attachments or comments.")
)

// Only look up IDs in the original page snapshot. Never follow a URL or use
// the document ID from a model-supplied link to choose a document.
func (w *work) commentID(ref string) string {
	if vault.ValidID(ref) {
		return ref
	}
	u, err := url.Parse(ref)
	if err != nil || (u.Path != w.in.Page && !strings.HasPrefix(ref, "#")) {
		return ""
	}
	id, ok := strings.CutPrefix(u.Fragment, "comment-")
	if !ok || !vault.ValidID(id) {
		return ""
	}
	return id
}

type commentCursor struct {
	ThreadID   string `json:"threadId"`
	Offset     int    `json:"offset"`
	ByteOffset int    `json:"byteOffset,omitempty"`
}

func (w *work) commentResult(call toolCall) (any, error) {
	args := jsontext.Value(call.Function.Arguments)
	if args.Kind() != '{' {
		return nil, errTool
	}
	switch call.Function.Name {
	case "list_comments":
		var page struct {
			Offset int `json:"offset"`
		}
		if json.Unmarshal(args, &page, json.RejectUnknownMembers(true)) != nil || page.Offset < 0 || page.Offset > len(w.threads) {
			return nil, errTool
		}
		var comments []map[string]string
		for ; page.Offset < len(w.threads) && len(comments) < 20; page.Offset++ {
			t := &w.threads[page.Offset]
			if t.DocumentID != w.DocumentID || t.Status == "deleted" {
				continue
			}
			item := map[string]string{"threadId": t.ID, "status": t.Status, "quote": left(t.Quote, 160)}
			if n := len(t.Messages); n > 0 {
				item["latest"] = left(t.Messages[n-1].Text, 160)
			}
			comments = append(comments, item)
		}
		result := map[string]any{"comments": comments}
		if page.Offset < len(w.threads) {
			result["next"] = page
		}
		return result, nil
	case "read_comment":
		var cursor commentCursor
		if json.Unmarshal(args, &cursor, json.RejectUnknownMembers(true)) != nil || cursor.ThreadID == "" || cursor.Offset < 0 || cursor.ByteOffset < 0 {
			return nil, errTool
		}
		cursor.ThreadID = w.commentID(cursor.ThreadID)
		for i := range w.threads {
			t := &w.threads[i]
			if t.ID == cursor.ThreadID && t.DocumentID == w.DocumentID && t.Status != "deleted" {
				return readMessages(t, cursor)
			}
		}
		return map[string]string{"error": "Comment not found on this page."}, nil
	default:
		return nil, errTool
	}
}

// A single long AI message can exceed the discussion budget. Return a cursor
// into that message rather than dropping it or breaking a UTF-8 character.
func readMessages(t *vault.Thread, cursor commentCursor) (any, error) {
	if cursor.Offset >= len(t.Messages) || !boundary(t.Messages[cursor.Offset].Text, cursor.ByteOffset) {
		return nil, errTool
	}
	remaining := 8192
	var messages []exchange
	for cursor.Offset < len(t.Messages) && len(messages) < 12 {
		m := t.Messages[cursor.Offset]
		body := m.Text[cursor.ByteOffset:]
		text := left(body, remaining)
		if text != "" {
			messages = append(messages, exchange{Author: left(m.Author, 128), Text: text})
			remaining -= len(text)
		}
		if len(text) < len(body) {
			cursor.ByteOffset += len(text)
			break
		}
		cursor.Offset++
		cursor.ByteOffset = 0
	}
	result := map[string]any{"threadId": t.ID, "status": t.Status, "quote": left(t.Quote, 512), "messages": messages}
	if cursor.Offset < len(t.Messages) {
		result["next"] = cursor
	}
	return result, nil
}

func (w *work) addComments(answer completion) error {
	w.commentBytes += len(answer.Content)
	w.toolHistory = append(w.toolHistory, message{Role: "assistant", Content: answer.Content, ToolCalls: answer.ToolCalls})
	for _, call := range answer.ToolCalls {
		result, err := w.commentResult(call)
		if err != nil {
			return err
		}
		data, err := json.Marshal(result)
		if err != nil {
			return errTool
		}
		w.commentBytes += len(call.ID) + len(call.Function.Arguments) + len(data)
		if w.commentBytes > 64<<10 {
			return errCalls
		}
		w.toolHistory = append(w.toolHistory, message{Role: "tool", ToolCallID: call.ID, Content: string(data)})
	}
	return nil
}

// The assistant can read comment data before answering or starting an edit.
// Subsequent regions receive those same results, never another region's edits.
func (s *Service) completeRegion(ctx context.Context, w *work, in input, continuing bool, stream func(string)) (completion, error) {
	text, err := json.Marshal(in)
	if err != nil {
		return completion{}, errProvider
	}
	var content any = string(text)
	if len(w.images) != 0 {
		parts := []any{map[string]any{"type": "text", "text": content}}
		for _, image := range w.images {
			parts = append(parts, map[string]any{"type": "image_url", "image_url": map[string]string{"url": image}})
		}
		content = parts
	}
	instructions := policy
	query := completionRequest{Model: w.Model, ReasoningEffort: w.ReasoningEffort}
	if in.Editable != nil {
		query.Tools = append(query.Tools, applyEdits)
	}
	if continuing {
		instructions += continuation
		stream = nil
	} else if w.ThreadID == "" {
		instructions += commentPolicy
		query.Tools = append(query.Tools, listComments, readComment)
	}
	query.Messages = []message{{Role: "system", Content: instructions}, {Role: "user", Content: content}}
	for {
		if err := ctx.Err(); err != nil {
			return completion{}, err
		}
		w.callsLeft--
		query.Messages = append(query.Messages[:2], w.toolHistory...)
		answer, err := s.provider.complete(ctx, query, stream)
		if err != nil || len(answer.ToolCalls) == 0 {
			return answer, err
		}
		if len(answer.ToolCalls) == 1 && answer.ToolCalls[0].Function.Name == "apply_edits" {
			if in.Editable == nil {
				return completion{}, errCalls
			}
			return answer, nil
		}
		if continuing || w.ThreadID != "" {
			return completion{}, errTool
		}
		if w.callsLeft == 0 {
			return completion{}, errCalls
		}
		if err := w.addComments(answer); err != nil {
			return completion{}, err
		}
	}
}
