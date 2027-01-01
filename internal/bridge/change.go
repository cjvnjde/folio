package bridge

import (
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
)

// change is what every call that changes the vault carries.
type change struct {
	Expected int64  `json:"expectedRevision" jsonschema:"Current revision of the entry, or 0 for something new"`
	Key      string `json:"idempotencyKey" jsonschema:"Unique for each change. Repeat it only to repeat the same call"`
}

// direct saves the changes of the shared tools at once. A call says which
// revision it knows and has a key, so that it can be repeated.
type direct struct {
	access
	change
	call    *tools.Call
	screens *tools.Screens
	limit   int64 // of a file, in bytes
}

// Begin checks the call against what is there now. The fingerprint is that of
// the submitted arguments, not of the generated operation, which contains server
// time and text derived from the note before the edit.
func (d *direct) Begin(tool string, args any, on tools.Target) (*tools.Change, tools.Fields, error) {
	known, err := json.Marshal(d.change)
	if err != nil {
		return nil, nil, err
	}
	call, err := json.Marshal(args)
	if err != nil {
		return nil, nil, err
	}
	// The fields that every change has come first.
	return d.begin(tool, slices.Concat(known[:len(known)-1], []byte(","), call[1:]), on)
}

func (d *direct) begin(tool string, args []byte, on tools.Target) (*tools.Change, tools.Fields, error) {
	if strings.TrimSpace(d.Key) == "" || len(d.Key) > 256 {
		return nil, nil, failure("invalid_key", "Give an idempotencyKey of up to 256 bytes.")
	}
	if on.State == tools.Absent && d.Expected != 0 || on.State != tools.Absent && (d.Expected <= 0 || on.Ref == "") {
		return nil, nil, failure("invalid_revision", "Give the current revision of the entry as expectedRevision, or 0 for something new.")
	}
	ch := &tools.Change{Seed: d.info.UserID + ":" + d.Key}
	now := time.Now().UTC()
	ch.Operation = vault.Operation{
		// Vaults hold fingerprints of this form, with its newline.
		OpID: "mcp-" + digest(ch.Seed), RequestHash: digest(`["` + tool + `",` + string(args) + "]\n"),
		DeviceID: "mcp-" + d.info.UserID[:32], DeviceSequence: now.UnixMicro(), BaseRevision: d.Expected,
		Source: vault.SourceMCP, Strict: true, RestrictedFolder: d.folder, EditedAt: now,
	}
	// A repeated call comes before the check of the revision, or a lost answer
	// could never be fetched again.
	r, err := d.store.Replay(ch.OpID, ch.RequestHash)
	switch {
	case err == nil:
		out, err := d.receipt(r)
		return ch, out, err
	case errors.Is(err, vault.ErrRejected):
		return nil, nil, failure("idempotency_conflict", "This idempotencyKey belongs to another call. Use a new one.")
	case errors.Is(err, vault.ErrStale):
		return nil, nil, failure("not_found", "This call was done before, and what it changed was deleted for good since. Use a new idempotencyKey to do it again.")
	case !errors.Is(err, vault.ErrNotFound):
		return nil, nil, err
	}
	if on.State == tools.Absent {
		return ch, nil, nil
	}
	if ch.Before, err = d.call.Find(on); err != nil {
		return nil, nil, err
	}
	ch.EntityID = ch.Before.ID
	if ch.Before.Revision != d.Expected {
		out, err := d.stale(ch.Operation)
		return ch, out, err
	}
	return ch, nil, nil
}

func (d *direct) Apply(ch *tools.Change) (tools.Fields, error) {
	if len(ch.Folds) > 0 {
		// The file stays the same, and doing it again changes nothing.
		return tools.Fields{"id": ch.EntityID, "revision": ch.Before.Revision}, d.store.SaveFolds(ch.EntityID, ch.Folds)
	}
	if ch.Resize != nil {
		if ch.Resize.Kept != nil {
			if err := d.store.ChangeSizes([]vault.KeptSize{*ch.Resize.Kept}); err != nil {
				return nil, err
			}
		}
		return tools.Fields{"id": ch.EntityID, "revision": ch.Before.Revision}, nil
	}
	if ch.Spelling != nil {
		if ch.EntityID == "" && d.folder != "" {
			return nil, failure("insufficient_scope", "Only an unrestricted grant can change global spell check.")
		}
		change := vault.SpellingStateChange(ch.EntityID, ch.Spelling.Enabled)
		if err := d.store.ChangeState("mcp-"+d.info.UserID[:min(32, len(d.info.UserID))], []vault.StateChange{change}, time.Now()); err != nil {
			return nil, err
		}
		if ch.EntityID == "" {
			return tools.Fields{"ok": true}, nil
		}
		return tools.Fields{"id": ch.EntityID, "revision": ch.Before.Revision}, nil
	}
	if ch.Copy != nil {
		data, err := d.content(*ch.Copy)
		if err != nil {
			return nil, err
		}
		ch.Data = data
	}
	r, err := d.store.Apply(ch.Operation)
	switch {
	case err == nil:
		return d.receipt(r)
	case errors.Is(err, vault.ErrStale):
		return d.stale(ch.Operation)
	case errors.Is(err, vault.ErrOutside):
		if _, ok := tools.At(d.call.Files, d.folder); !ok {
			return nil, failure("invalid_destination", "Your folder "+d.folder+" doesn't exist. Only the owner can create it.")
		}
		return nil, failure("mutation_rejected", "Notes outside of your folder have links that would have to change with this, and you may not change them. Nothing was done. Use another name, or ask the owner to do it.")
	case errors.Is(err, vault.ErrRejected), errors.Is(err, vault.ErrNotFound):
		return nil, failure("mutation_rejected", "Folio turned this change down and did none of it: "+err.Error()+".")
	}
	return nil, err
}

// content reads an attachment to copy it.
func (d *direct) content(e vault.Entry) ([]byte, error) {
	if e.Size > d.limit {
		return nil, failure("upload_too_large", "The file is too large to copy.")
	}
	f, current, err := d.call.Files.Asset(e.ID)
	if err != nil {
		return nil, failure("not_found", "The file is gone.")
	}
	defer f.Close()
	if current != e {
		return nil, failure("stale_revision", "The file changed. Look at it again.")
	}
	data := make([]byte, e.Size)
	_, err = io.ReadFull(f, data)
	return data, err
}

// Editable has no limits: a grant is for whole files.
func (d *direct) Editable(string) []tools.Span { return nil }

func (d *direct) Look(call tools.CanvasCall) (tools.CanvasResult, error) {
	call.Saved = true
	return d.screens.Ask(d.ctx, call)
}

// Draw has a browser make the change, and saves the file that it returns.
func (d *direct) Draw(ch *tools.Change, edit tools.CanvasEdit) (tools.CanvasResult, tools.Fields, error) {
	call := tools.CanvasCall{Edits: []tools.CanvasEdit{edit}, Saved: true}
	if ch.Before.ID != "" {
		call.Entry = &ch.Before.Entry
	}
	seen, err := d.screens.Ask(d.ctx, call)
	if err != nil {
		return seen, nil, err
	}
	if seen.File == "" || int64(len(seen.File)) > d.limit {
		return seen, nil, failure("upload_too_large", "The canvas would be too large.")
	}
	ch.Data = []byte(seen.File)
	out, err := d.Apply(ch)
	return seen, out, err
}

// receipt never has the text of a note, which a client that only comments or
// writes may not read. A repeated call is subject to the current grant, too.
func (d *direct) receipt(r vault.Receipt) (tools.Fields, error) {
	if !tools.Inside(d.folder, r.Path) {
		return nil, failure("not_found", "The entry is outside the folder of this grant.")
	}
	return tools.Fields{"id": r.ID, "revision": r.Revision}, nil
}

func (d *direct) stale(op vault.Operation) (tools.Fields, error) {
	// The same call may have been repeated at the same time and be done by now.
	if r, err := d.store.Replay(op.OpID, op.RequestHash); err == nil {
		return d.receipt(r)
	}
	details := tools.Fields{"expectedRevision": op.BaseRevision}
	if slices.Contains(d.info.Scopes, scopeRead) {
		if e, ok := d.call.Files.Lookup(op.EntityID); ok {
			details["currentRevision"] = e.Revision
		}
	}
	return nil, &tools.Problem{
		Code: "stale_revision", Message: "The entry changed. Read it again, and send the change with its current revision and a new idempotencyKey.",
		Details: details,
	}
}
