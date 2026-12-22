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

const layoutProperties = `"fullWidth":{"type":"boolean","description":"Fill the usable page width, preserving the natural aspect ratio for pictures."},
  "width":{"type":"integer","minimum":48,"maximum":8192},
  "height":{"type":"integer","minimum":32,"maximum":8192},
  "widthScale":{"type":"number","minimum":0.1,"maximum":10},
  "heightScale":{"type":"number","minimum":0.1,"maximum":10},
  "reset":{"type":"boolean"}`

var readAttachment = jsontext.Value(`{
  "type":"function","function":{
    "name":"read_attachment",
    "description":"Read a supported attachment when necessary. Use an onDemand files[].path or an exact asset path discovered through search_vault. For images and PDFs this adds media to the user message. For text this adds readOnly excerpts. Linking, embedding or resizing does not require this call.",
    "parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"],"additionalProperties":false}
  }}`)

var applyEdits = jsontext.Value(`{
  "type":"function", "function":{
    "name":"apply_edits",
    "description":"Call alone, once, with all changes to the supplied editable regions. The editor applies validated edits atomically. Include a brief Markdown summary in reply.",
    "parameters":{
      "type":"object", "additionalProperties":false, "required":["reply","edits"],
      "properties":{
        "reply":{"type":"string"},
        "edits":{"type":"array","maxItems":128,"items":{
          "type":"object", "additionalProperties":false, "required":["regionId","expected"],
          "properties":{
            "regionId":{"type":"string","description":"Copy editable.regionId exactly."},
            "expected":{"type":"string","description":"Exact unique substring of editable.text, including whitespace and line endings. Include adjacent words to disambiguate or insert. Empty only for an empty region."},
             "replacement":{"type":"string","description":"New Markdown replacing expected, or empty to delete. Omit for layout."},
            "layout":{"type":"object","description":"Resize the block containing expected without changing its source. Use instead of replacement.","additionalProperties":false,
            "properties":{` + layoutProperties + `,"equalColumns":{"type":"boolean"},"columnWidths":{"type":"array","maxItems":256,"items":{"type":"integer","minimum":64,"maximum":4096}}}}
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
        "threadId":{"type":"string","description":"Thread ID or the full link containing /n/<page>#comment-<threadId>. <page> is a page ID or a readable name with a short code."},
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
	remaining := discussionBytes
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

func (w *work) lookup(call toolCall) (any, error) {
	w.lookups++
	if w.lookups > 64 {
		return nil, errCalls
	}
	if w.progress != nil {
		w.progress(activity(call.Function.Name))
	}
	switch call.Function.Name {
	case "search_vault", "read_note":
		return w.vaultResult(call)
	case "list_tags", "list_templates", "fill_template":
		return w.markupResult(call)
	case "web_search", "open_url":
		return w.web.result(w.ctx, call)
	case "read_attachment":
		var args struct {
			Path string `json:"path"`
		}
		if json.Unmarshal([]byte(call.Function.Arguments), &args, json.RejectUnknownMembers(true)) != nil {
			return nil, errTool
		}
		entry, ok := w.available[args.Path]
		if !ok {
			if len(w.in.Files) >= 6 || !vault.ValidPath(args.Path) {
				return nil, errTool
			}
			for _, file := range w.in.Files {
				if file.Path == args.Path {
					return nil, errTool
				}
			}
			tree, _ := w.docs.Tree()
			for _, e := range tree {
				if e.Kind == "asset" && !e.Deleted && e.Path == args.Path {
					entry = e
					break
				}
			}
			if entry.ID == "" {
				return nil, errTool
			}
			w.in.Files = append(w.in.Files, describeFile(w.in.Document, entry))
		}
		delete(w.available, args.Path)
		if err := w.load(entry); err != nil {
			return nil, err
		}
		return map[string]string{"path": args.Path, "result": "Attached to user message as read-only context."}, nil
	case "search_page", "read_page":
		if w.in.Lines == 0 {
			return nil, errTool
		}
		w.snapshotCalls++
		if w.snapshotCalls > 32 {
			return nil, errCalls
		}
		if call.Function.Name == "search_page" {
			return w.searchPage(call.Function.Arguments)
		}
		return w.readPage(call.Function.Arguments)
	case "list_comments", "read_comment":
		if w.ThreadID == "" {
			return w.commentResult(call)
		}
	}
	return nil, errTool
}

func (w *work) addResults(answer completion) error {
	const budget = 64 << 10
	w.toolBytes += len(answer.Content)
	w.toolHistory = append(w.toolHistory, message{Role: "assistant", Content: answer.Content, ToolCalls: answer.ToolCalls})
	for _, call := range answer.ToolCalls {
		w.toolBytes += len(call.ID) + len(call.Type) + len(call.Function.Name) + len(call.Function.Arguments)
		if w.toolBytes > budget {
			return errCalls
		}
		result, err := w.lookup(call)
		if err != nil {
			return err
		}
		data, err := json.Marshal(result)
		if err != nil {
			return errTool
		}
		w.toolBytes += len(data)
		if w.toolBytes > budget {
			return errCalls
		}
		w.toolHistory = append(w.toolHistory, message{Role: "tool", ToolCallID: call.ID, Content: string(data)})
	}
	return nil
}

func (s *Service) complete(ctx context.Context, w *work, stream func(string)) (completion, error) {
	instructions := policy
	switch w.Theme {
	case "light":
		instructions += "Folio is currently in light mode. "
	case "dark":
		instructions += "Folio is currently in dark mode. "
	}
	query := completionRequest{Model: w.Model, ReasoningEffort: w.ReasoningEffort}
	query.Tools = append(query.Tools, applyEdits, searchVault, readNote, listTags, listTemplates, fillTemplate, readAttachment, openURL)
	if w.web.searchEnabled() {
		query.Tools = append(query.Tools, webSearch)
	}
	instructions += vaultPolicy + markupPolicy
	if len(w.in.Passages) > 0 {
		instructions += " The numbered @selection:N references in this instruction identify passages by regionId. Each passages[].text is separately editable. Only edit passages requested by the user. Keep comparison and reference passages unchanged. Never insert reference tokens into the note."
	} else if len(w.Passages) == 1 {
		instructions += " The numbered @selection reference in this instruction means the supplied selection. Use the supplied editable region IDs. Never insert the reference token into the note."
	}
	if w.in.Lines > 0 {
		instructions += snapshotPolicy
		query.Tools = append(query.Tools, searchPage, readPage)
	}
	if w.ThreadID == "" {
		instructions += commentPolicy + updatePolicy
		query.Tools = append(query.Tools, listComments, readComment, updateVault)
	}
	query.Messages = []message{{Role: "system", Content: instructions}, {Role: "user"}}
	remaining := 16 << 20
	for {
		if err := ctx.Err(); err != nil {
			return completion{}, err
		}
		// Rebuild the multimodal message after a tool read. Charge the bytes
		// actually sent on each call, including subsequent tool follow-ups.
		if w.mediaBytes > remaining {
			return completion{}, errCalls
		}
		remaining -= w.mediaBytes
		text, err := json.Marshal(w.in)
		if err != nil {
			return completion{}, errProvider
		}
		var content any = string(text)
		if len(w.media) > 0 {
			content = append([]any{map[string]any{"type": "text", "text": content}}, w.media...)
		}
		query.Messages[1].Content = content
		w.callsLeft--
		query.Messages = append(query.Messages[:2], w.toolHistory...)
		answer, err := s.provider.complete(ctx, query, stream)
		if err != nil || len(answer.ToolCalls) == 0 {
			return answer, err
		}
		if len(answer.ToolCalls) == 1 && (answer.ToolCalls[0].Function.Name == "apply_edits" || (answer.ToolCalls[0].Function.Name == "update_vault" && w.ThreadID == "")) {
			return answer, nil
		}
		if w.callsLeft == 0 {
			return completion{}, errCalls
		}
		if err := w.addResults(answer); err != nil {
			return completion{}, err
		}
	}
}
