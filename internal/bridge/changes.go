package bridge

import (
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
	if slices.Contains(a.info.Scopes, scopeRead) {
		if doc, ok := a.entry(op.EntityID); ok {
			out["currentRevision"] = doc.Revision
		}
	}
	return out
}

// target is what a tool changes and the state it has to be in.
type target struct {
	id    string
	state state
}

type state int

const (
	absent      state = iota // the change creates it, at revision zero
	inPlace                  // a note, attachment or folder
	noteInPlace              // a note whose text the change needs
	inTrash
)

var newEntry = target{state: absent}

func liveEntry(id string) target    { return target{id, inPlace} }
func liveNote(id string) target     { return target{id, noteInPlace} }
func trashedEntry(id string) target { return target{id, inTrash} }

// find reads the target. The document has text only for a note.
func (a access) find(t target) (vault.Document, bool) {
	if t.state == noteInPlace {
		return a.note(t.id)
	}
	entry, ok := a.entry(t.id)
	return vault.Document{Entry: entry}, ok && entry.Deleted == (t.state == inTrash)
}

// apply runs a change once per key. build completes the operation from the
// target as it is now, or returns the code of what is wrong.
func (a access) apply(c change, tool string, on target, args any, build func(*vault.Operation, vault.Document) string) result {
	op, doc, out := a.prepare(c, tool, on, args)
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
func (a access) prepare(c change, tool string, on target, args any) (vault.Operation, vault.Document, result) {
	reject := func(out result) (vault.Operation, vault.Document, result) {
		return vault.Operation{}, vault.Document{}, out
	}
	if strings.TrimSpace(c.Key) == "" || len(c.Key) > 256 {
		return reject(failure("invalid_key"))
	}
	if on.state == absent && c.Expected != 0 || on.state != absent && (c.Expected <= 0 || on.id == "") {
		return reject(failure("invalid_revision"))
	}
	call, err := json.Marshal([]any{tool, args})
	if err != nil {
		return reject(failure("invalid_arguments"))
	}
	op := vault.Operation{
		// The newline is part of the fingerprints that vaults already hold.
		OpID: "mcp-" + digest(a.info.UserID+":"+c.Key), RequestHash: digest(append(call, '\n')),
		DeviceID: "mcp-" + a.info.UserID[:32], EntityID: on.id, BaseRevision: c.Expected,
		Source: "mcp", Strict: true, RestrictedFolder: a.folder, EditedAt: time.Now().UTC(),
	}
	op.DeviceSequence = op.EditedAt.UnixMicro()
	r, err := a.store.Replay(op.OpID, op.RequestHash)
	if err == nil {
		return reject(a.receipt(r))
	}
	if !errors.Is(err, vault.ErrNotFound) {
		return reject(failure("idempotency_conflict"))
	}
	if on.state == absent {
		return op, vault.Document{}, nil
	}
	doc, ok := a.find(on)
	if !ok {
		return reject(failure("not_found"))
	}
	if doc.Revision != c.Expected {
		return reject(a.stale(op))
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
	if !a.destination(in.Path) {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "create_note", newEntry, in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind = vault.OpKindCreate
		op.FileKind = vault.KindNote
		op.EntityID = digest("note:" + op.OpID)[:32]
		op.Path = in.Path
		op.Text = in.Text
		return ""
	})
}

func (a access) patch(in patchArgs) result {
	return a.apply(in.change, "patch_note", liveNote(in.ID), in, func(op *vault.Operation, doc vault.Document) string {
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
	return a.apply(in.change, "move_note", liveNote(in.ID), in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind = vault.OpKindMove
		op.Path = in.Path
		return ""
	})
}
