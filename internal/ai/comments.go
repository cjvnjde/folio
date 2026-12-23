package ai

import (
	"encoding/json/jsontext"
	"net/url"
	"strings"

	"folio/internal/vault"
)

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
        "threadId":{"type":"string","description":"Thread ID or the full link containing /n/<page>#comment-<threadId>. <page> is a page ID or a readable name with a short code."},
        "offset":{"type":"integer","minimum":0},"byteOffset":{"type":"integer","minimum":0}
      }
    }
  }
}`)

type commentCursor struct {
	ThreadID   string `json:"threadId"`
	Offset     int    `json:"offset"`
	ByteOffset int    `json:"byteOffset,omitzero"`
}

func (w *work) commentResult(call toolCall) (any, error) {
	switch call.Function.Name {
	case "list_comments":
		var page struct {
			Offset int `json:"offset"`
		}
		if err := arguments(call.Function.Arguments, &page); err != nil {
			return nil, err
		}
		if page.Offset < 0 || page.Offset > len(w.threads) {
			return nil, mistake("This page has no comments at that offset.")
		}
		var comments []map[string]string
		for ; page.Offset < len(w.threads) && len(comments) < 20; page.Offset++ {
			t := &w.threads[page.Offset]
			if t.DocumentID != w.DocumentID {
				continue
			}
			item := map[string]string{"threadId": t.ID, "status": string(t.Status), "quote": left(t.Quote, 160)}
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
		if err := arguments(call.Function.Arguments, &cursor); err != nil {
			return nil, err
		}
		cursor.ThreadID = w.commentID(cursor.ThreadID)
		for i := range w.threads {
			t := &w.threads[i]
			if t.ID == cursor.ThreadID && t.DocumentID == w.DocumentID {
				return readMessages(t, cursor)
			}
		}
		return nil, mistake("Comment not found on this page.")
	default:
		return nil, errTool
	}
}

// Only look up IDs in the original page snapshot. Never follow a URL or use
// the document ID from a model-supplied link to choose a document.
func (w *work) commentID(ref string) string {
	if vault.ValidID(ref) {
		return ref
	}
	u, err := url.Parse(ref)
	if err != nil {
		return ""
	}
	page, ok := strings.CutPrefix(u.Path, "/n/")
	if !strings.HasPrefix(ref, "#") && (!ok || !vault.LinksTo(page, w.DocumentID)) {
		return ""
	}
	id, ok := strings.CutPrefix(u.Fragment, "comment-")
	if !ok || !vault.ValidID(id) {
		return ""
	}
	return id
}

// A single long AI message can exceed the discussion budget. Return a cursor
// into that message rather than dropping it or breaking a UTF-8 character.
func readMessages(t *vault.Thread, cursor commentCursor) (any, error) {
	if cursor.Offset < 0 || cursor.Offset >= len(t.Messages) || !boundary(t.Messages[cursor.Offset].Text, cursor.ByteOffset) {
		return nil, mistake("This comment has no message at that offset. Pass next unchanged.")
	}
	remaining := discussionBytes
	var messages []Remark
	for cursor.Offset < len(t.Messages) && len(messages) < 12 {
		m := t.Messages[cursor.Offset]
		body := m.Text[cursor.ByteOffset:]
		text := left(body, remaining)
		if text != "" {
			messages = append(messages, Remark{Author: left(m.Author, 128), Text: text})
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
