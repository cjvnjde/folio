package bridge

import (
	"strings"

	"folio/internal/merge"
	"folio/internal/vault"
)

type passage struct {
	Quote string `json:"quote" jsonschema:"Exact nonempty Markdown substring to comment on"`
	From  *int   `json:"from,omitempty" jsonschema:"UTF-16 start offset, required if the quote occurs more than once"`
}

func (p passage) anchor(t *vault.Thread, doc vault.Document) bool {
	if p.Quote == "" {
		return false
	}
	at := strings.Index(doc.Text, p.Quote)
	if at < 0 {
		return false
	}
	if p.From != nil {
		prefix, err := merge.Slice(doc.Text, 0, *p.From)
		if err != nil {
			return false
		}
		at = len(prefix)
	} else if at != strings.LastIndex(doc.Text, p.Quote) {
		return false
	}
	from := units(doc.Text[:at])
	to := from + units(p.Quote)
	quote, err := merge.Slice(doc.Text, from, to)
	if err != nil || quote != p.Quote {
		return false
	}
	t.From, t.To, t.Quote, t.Visible = from, to, quote, quote
	t.Status, t.BaseRevision = vault.ThreadStatusOpen, doc.Revision
	// Keep nearby characters to disambiguate repeated text after an edit.
	prefix := []rune(doc.Text[max(0, at-256):at])
	end := at + len(quote)
	suffix := []rune(doc.Text[end:min(len(doc.Text), end+256)])
	t.Prefix = string(prefix[max(0, len(prefix)-48):])
	t.Suffix = string(suffix[:min(len(suffix), 48)])
	return true
}

type newThreadArgs struct {
	entryChange
	passage
	Text string `json:"text"`
}

func (a access) createThread(in newThreadArgs) result {
	if strings.TrimSpace(in.Text) == "" {
		return failure("empty_reply")
	}
	id := digest("thread:" + a.info.UserID + ":" + in.Key)[:32]
	out := a.apply(in.change, "create_thread", in.ID, in, func(op *vault.Operation, doc vault.Document) string {
		t := vault.Thread{ID: id, DocumentID: doc.ID, UpdatedAt: op.EditedAt}
		if !in.anchor(&t, doc) {
			return "text_mismatch"
		}
		t.Messages = []vault.Message{{ID: digest("message:" + op.OpID)[:32], Author: "mcp", Text: in.Text, At: op.EditedAt}}
		op.Kind, op.Thread = vault.OpKindThread, &t
		return ""
	})
	if out["code"] == nil {
		out["threadId"] = id
	}
	return out
}

type reanchorArgs struct {
	threadArgs
	passage
}

func (a access) reanchor(in reanchorArgs) result {
	return a.apply(in.change, "reanchor_thread", in.ID, in, func(op *vault.Operation, doc vault.Document) string {
		for _, t := range doc.Threads {
			if t.ID != in.ThreadID {
				continue
			}
			if !in.anchor(&t, doc) {
				return "text_mismatch"
			}
			op.Kind, op.Thread = vault.OpKindThread, &t
			return ""
		}
		return "not_found"
	})
}
func (a access) reopen(in threadArgs) result       { return a.discuss(in, "reopen", "", in) }
func (a access) deleteThread(in threadArgs) result { return a.discuss(in, "delete_thread", "", in) }
