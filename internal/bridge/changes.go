package bridge

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"folio/internal/vault"
)

type change struct {
	Expected int64  `json:"expectedRevision" jsonschema:"Exact current entry revision, or zero for creation"`
	Key      string `json:"idempotencyKey" jsonschema:"Unique per mutation; reuse only for an exact retry"`
}
type createArgs struct {
	change
	Path string `json:"path" jsonschema:"Vault-relative destination ending in .md"`
	Text string `json:"text"`
}
type patchArgs struct {
	change
	noteArgs
	ExpectedText string `json:"expectedText" jsonschema:"Unique exact old text; empty only for an empty note"`
	Replacement  string `json:"replacement"`
}
type moveArgs struct {
	change
	noteArgs
	Path string `json:"path" jsonschema:"New vault-relative path ending in .md"`
}
type threadArgs struct {
	change
	noteArgs
	ThreadID string `json:"threadId"`
}
type replyArgs struct {
	threadArgs
	Text string `json:"text"`
}

func (a access) receipt(r vault.Receipt) result {
	if !inside(a.folder, r.Path) {
		return failure("not_found")
	}
	// Never return canonical text or merge alternatives to comment/write-only
	// clients. A replay is subject to the current grant, too.
	return result{"id": r.ID, "revision": r.Revision}
}

func (a access) stale(op vault.Operation) result {
	// A simultaneous retry may have committed after the initial Replay.
	if r, err := a.store.Replay(op.OpID, op.RequestHash); err == nil {
		return a.receipt(r)
	}
	out := result{"code": "stale_revision", "expectedRevision": op.BaseRevision, "message": "Read again and submit a new mutation with a new idempotency key."}
	if slices.Contains(a.info.Scopes, "read") {
		if doc, ok := a.entry(op.EntityID); ok {
			out["currentRevision"] = doc.Revision
		}
	}
	return out
}

func (a access) apply(c change, method, id string, args any, build func(*vault.Operation, vault.Document) string) result {
	op, doc, out := a.prepare(c, method, id, args)
	if out != nil {
		return out
	}
	if problem := build(&op, doc); problem != "" {
		return failure(problem)
	}
	return a.commit(op)
}

// Fingerprint the submitted arguments, not the generated operation (which
// contains server time and text derived from the pre-edit snapshot). Replay
// precedes the revision check so a lost response is safe to retry.
func (a access) prepare(c change, method, id string, args any) (vault.Operation, vault.Document, result) {
	if strings.TrimSpace(c.Key) == "" || len(c.Key) > 256 {
		return vault.Operation{}, vault.Document{}, failure("invalid_key")
	}
	if method == "create_note" || method == "create_folder" || method == "duplicate_file" || method == "upload_asset" && id == "" {
		if c.Expected != 0 {
			return vault.Operation{}, vault.Document{}, failure("invalid_revision")
		}
	} else if c.Expected <= 0 || id == "" {
		return vault.Operation{}, vault.Document{}, failure("invalid_revision")
	}
	h := sha256.New()
	if err := json.NewEncoder(h).Encode([]any{method, args}); err != nil {
		return vault.Operation{}, vault.Document{}, failure("invalid_arguments")
	}
	op := vault.Operation{
		OpID: "mcp-" + digest(a.info.UserID+":"+c.Key), RequestHash: hex.EncodeToString(h.Sum(nil)),
		DeviceID: "mcp-" + a.info.UserID[:32], EntityID: id, BaseRevision: c.Expected,
		Source: "mcp", Strict: true, RestrictedFolder: a.folder, EditedAt: time.Now().UTC(),
	}
	op.DeviceSequence = op.EditedAt.UnixMicro()
	r, err := a.store.Replay(op.OpID, op.RequestHash)
	if err == nil {
		return vault.Operation{}, vault.Document{}, a.receipt(r)
	}
	if !errors.Is(err, vault.ErrNotFound) {
		return vault.Operation{}, vault.Document{}, failure("idempotency_conflict")
	}
	var doc vault.Document
	if id != "" {
		entry, ok := a.entry(id)
		if !ok || entry.Deleted != (method == "restore") {
			return vault.Operation{}, vault.Document{}, failure("not_found")
		}
		switch method {
		case "move_entry", "trash", "restore", "restore_version", "upload_asset":
			doc.Entry = entry
		default:
			doc, ok = a.note(id)
			if !ok {
				return vault.Operation{}, vault.Document{}, failure("not_found")
			}
		}
		if doc.Revision != c.Expected {
			return vault.Operation{}, vault.Document{}, a.stale(op)
		}
	}
	return op, doc, nil
}

func (a access) commit(op vault.Operation) result {
	r, err := a.store.Apply(op)
	if errors.Is(err, vault.ErrStale) {
		return a.stale(op)
	}
	if err != nil {
		return failure("mutation_rejected")
	}
	return a.receipt(r)
}

func (a access) create(in createArgs) result {
	if !inside(a.folder, in.Path) || in.Path == a.folder {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "create_note", "", in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind = vault.OpKindCreate
		op.FileKind = vault.KindNote
		op.EntityID = digest("note:" + op.OpID)[:32]
		op.Path = in.Path
		op.Text = in.Text
		return ""
	})
}

func (a access) patch(in patchArgs) result {
	return a.apply(in.change, "patch_note", in.ID, in, func(op *vault.Operation, doc vault.Document) string {
		at := strings.Index(doc.Text, in.ExpectedText)
		if at < 0 || at != strings.LastIndex(doc.Text, in.ExpectedText) {
			return "text_mismatch"
		}
		op.Kind = vault.OpKindEdit
		op.Text = doc.Text[:at] + in.Replacement + doc.Text[at+len(in.ExpectedText):]
		return ""
	})
}

func (a access) move(in moveArgs) result {
	// Link repair can change other notes outside a folder grant.
	if a.folder != "" {
		return failure("unrestricted_folder_required")
	}
	if !vault.ValidPath(in.Path) {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "move_note", in.ID, in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind = vault.OpKindMove
		op.Path = in.Path
		return ""
	})
}

func (a access) reply(in replyArgs) result {
	if strings.TrimSpace(in.Text) == "" {
		return failure("empty_reply")
	}
	return a.discuss(in.threadArgs, "reply", in.Text, in)
}

func (a access) resolve(in threadArgs) result {
	return a.discuss(in, "resolve", "", in)
}

func (a access) discuss(in threadArgs, method, text string, args any) result {
	return a.apply(in.change, method, in.ID, args, func(op *vault.Operation, doc vault.Document) string {
		for _, t := range doc.Threads {
			if t.ID != in.ThreadID {
				continue
			}
			switch method {
			case "reply":
				t.Messages = append(t.Messages, vault.Message{ID: digest("message:" + op.OpID)[:32], Author: "mcp", Text: text, At: op.EditedAt})
			case "resolve":
				t.Status = vault.ThreadStatusResolved
			case "reopen":
				if t.Status == vault.ThreadStatusDetached {
					return "detached_thread"
				}
				t.Status = vault.ThreadStatusOpen
			case "delete_thread":
				op.DeleteThread = true
			}
			op.Kind = vault.OpKindThread
			op.Thread = &t
			return ""
		}
		return "not_found"
	})
}
