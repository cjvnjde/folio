package bridge

import (
	"slices"
	"strings"

	"folio/internal/merge"
	"folio/internal/offset"
	"folio/internal/vault"
)

func (a access) threads(in noteArgs) result {
	doc, ok := a.note(in.ID)
	if !ok {
		return failure("not_found")
	}
	return result{"id": doc.ID, "revision": doc.Revision, "threads": doc.Threads}
}

type threadArgs struct {
	change
	noteArgs
	ThreadID string `json:"threadId"`
}

// onThread changes one discussion of a note. edit gets a copy of it, and
// returns the code of what is wrong, if anything.
func (a access) onThread(in threadArgs, tool string, args any, edit func(*vault.Thread, *vault.Operation, vault.Document) string) result {
	return a.apply(in.change, tool, liveNote(in.ID), args, func(op *vault.Operation, doc vault.Document) string {
		i := slices.IndexFunc(doc.Threads, func(t vault.Thread) bool { return t.ID == in.ThreadID })
		if i < 0 {
			return "not_found"
		}
		t := doc.Threads[i]
		op.Kind, op.Thread = vault.OpKindThread, &t
		return edit(&t, op, doc)
	})
}

func message(op *vault.Operation, text string) vault.Message {
	return vault.Message{ID: digest("message:" + op.OpID)[:32], Author: "mcp", Text: text, At: op.EditedAt}
}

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
	from := offset.UTF16(doc.Text[:at])
	to := from + offset.UTF16(p.Quote)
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
	out := a.apply(in.change, "create_thread", liveNote(in.ID), in, func(op *vault.Operation, doc vault.Document) string {
		t := vault.Thread{ID: id, DocumentID: doc.ID, UpdatedAt: op.EditedAt, Messages: []vault.Message{message(op, in.Text)}}
		if !in.anchor(&t, doc) {
			return "text_mismatch"
		}
		op.Kind, op.Thread = vault.OpKindThread, &t
		return ""
	})
	if !out.failed() {
		out["threadId"] = id
	}
	return out
}

type replyArgs struct {
	threadArgs
	Text string `json:"text"`
}

func (a access) reply(in replyArgs) result {
	if strings.TrimSpace(in.Text) == "" {
		return failure("empty_reply")
	}
	return a.onThread(in.threadArgs, "reply", in, func(t *vault.Thread, op *vault.Operation, _ vault.Document) string {
		t.Messages = append(t.Messages, message(op, in.Text))
		return ""
	})
}

func (a access) resolve(in threadArgs) result {
	return a.onThread(in, "resolve", in, func(t *vault.Thread, _ *vault.Operation, _ vault.Document) string {
		t.Status = vault.ThreadStatusResolved
		return ""
	})
}

func (a access) reopen(in threadArgs) result {
	return a.onThread(in, "reopen", in, func(t *vault.Thread, _ *vault.Operation, _ vault.Document) string {
		if t.Status == vault.ThreadStatusDetached {
			return "detached_thread"
		}
		t.Status = vault.ThreadStatusOpen
		return ""
	})
}

func (a access) deleteThread(in threadArgs) result {
	return a.onThread(in, "delete_thread", in, func(_ *vault.Thread, op *vault.Operation, _ vault.Document) string {
		op.DeleteThread = true
		return ""
	})
}

type reanchorArgs struct {
	threadArgs
	passage
}

func (a access) reanchor(in reanchorArgs) result {
	return a.onThread(in.threadArgs, "reanchor_thread", in, func(t *vault.Thread, _ *vault.Operation, doc vault.Document) string {
		if !in.anchor(t, doc) {
			return "text_mismatch"
		}
		return ""
	})
}
