package tools

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"

	"folio/internal/offset"
	"folio/internal/vault"
)

// Changes is where the callers differ. A tool describes a change as the vault's
// own operation. MCP applies it at once. The assistant keeps all changes of a
// run, and the owner's browser makes them when the run is over: there they
// include text that is not saved yet, and can be undone.
type Changes interface {
	// Begin finds what a call wants to change. If the same call was made before,
	// it returns the answer from then, and a change that has only the Seed.
	Begin(tool string, args any, target Target) (*Change, Fields, error)
	// Apply makes the change that Begin started.
	Apply(*Change) (Fields, error)
	// Editable are the only parts of a note that the caller may change, or nil
	// for all of it.
	Editable(id string) []Span
	// Look asks the owner's browser how a canvas looks.
	Look(CanvasCall) (CanvasResult, error)
	// Draw makes the change of a canvas and tells how it looks then.
	Draw(*Change, CanvasEdit) (CanvasResult, Fields, error)
}

// Change is something to do in the vault.
type Change struct {
	vault.Operation
	// Seed is unique to the call and the same when it is repeated.
	Seed string
	// Before is what the change starts from. A new file has none.
	Before vault.Document
	// Edits are the parts of the text that an edit replaces, in order.
	Edits []Edit
	// Copy is the attachment whose content a new one gets.
	Copy *vault.Entry
	// Folds are sections to collapse or open. That changes nothing in the file, so there is
	// no operation with it.
	Folds []vault.Fold
	// Resize is a block size change. That changes nothing in the file, so there is no operation with it.
	Resize *BlockResize
	// Spelling changes whether spell check is on for one note or for the whole app.
	// That changes nothing in the file, so there is no operation with it.
	Spelling *SpellingChange
	// Outside tells that a new file is from the web or out of a ZIP. Only the server has it,
	// and the web can have another one tomorrow. So it can't wait for a browser to save it.
	Outside bool
}

// SpellingChange turns spell check on or off for one note (when EntityID is set) or globally.
type SpellingChange struct {
	Enabled bool
}

// BlockResize is a size change for one block of a note.
type BlockResize struct {
	Span   Span
	Quote  string
	Layout vault.BlockLayout
	// Kept is the server-computed size change, or nil when resetting a block that has no saved size.
	Kept *vault.KeptSize
}

// Span is a part of a text in bytes.
type Span struct{ From, To int }

// Edit replaces a part of a text.
type Edit struct {
	Span
	Text string
}

// Target is what a tool changes and the state it has to be in.
type Target struct {
	Ref   string
	State State
}

type State int

const (
	Absent      State = iota // the change creates it
	InPlace                  // a note, attachment or folder
	NoteInPlace              // a note whose text the change needs
	TextInPlace              // the same for a note or a text attachment
	InTrash
)

var newFile = Target{State: Absent}

// Find reads the target. The document has text only if the change needs it.
func (c *Call) Find(t Target) (vault.Document, error) {
	switch t.State {
	case NoteInPlace:
		return c.note(t.Ref)
	case TextInPlace:
		return c.text(t.Ref)
	}
	e, ok := c.entry(t.Ref)
	if !ok || e.Deleted != (t.State == InTrash) {
		return vault.Document{}, c.missing(t.Ref)
	}
	return vault.Document{Entry: e}, nil
}

// change runs a tool that changes the vault. build completes the change from
// what is there now, or tells what is wrong.
func (c *Call) change(tool string, args any, target Target, build func(*Change) error) (Fields, error) {
	ch, done, err := c.Changes.Begin(tool, args, target)
	if err != nil || done != nil {
		return done, err
	}
	if err := build(ch); err != nil {
		return nil, err
	}
	if ch.Kind == vault.OpKindMove || target == newFile {
		kind := cmp.Or(ch.Before.Kind, ch.FileKind, vault.KindAsset)
		if err := Free(c.Files, ch.Path, kind, ch.Before.ID); err != nil {
			return nil, err
		}
	}
	return c.Changes.Apply(ch)
}

// edit replaces parts of the text.
func (c *Call) edit(ch *Change, edits ...Edit) error {
	text := ch.Before.Text
	allowed := c.Changes.Editable(ch.Before.ID)
	edits = slices.DeleteFunc(edits, func(e Edit) bool { return text[e.From:e.To] == e.Text })
	slices.SortFunc(edits, func(a, b Edit) int {
		if a.From != b.From {
			return a.From - b.From
		}
		return a.To - b.To
	})
	var out strings.Builder
	at := 0
	for i, e := range edits {
		if i > 0 && (e.From < at || (e.From == e.To && edits[i-1].From == edits[i-1].To && e.From == edits[i-1].From)) {
			return problem("overlapping_edits", "Two edits change the same text. Join them.")
		}
		if allowed != nil && !within(allowed, e.Span) {
			return errOutside
		}
		if strings.ContainsRune(e.Text, 0) {
			return problem("invalid_text", "The text has a character that no file can have.")
		}
		out.WriteString(text[at:e.From])
		out.WriteString(e.Text)
		at = e.To
	}
	out.WriteString(text[at:])
	if out.Len() > vault.MaxNoteBytes {
		return problem("too_large", "The file would be too long.")
	}
	ch.Kind, ch.Text, ch.Edits = vault.OpKindEdit, out.String(), edits
	return nil
}

var errOutside = problem("out_of_scope", "Change only the text that the owner selected.")

func within(spans []Span, s Span) bool {
	return slices.ContainsFunc(spans, func(allowed Span) bool { return allowed.From <= s.From && s.To <= allowed.To })
}

// Quote names a part of a note by its text.
type Quote struct {
	Text string
	// From is where to start looking, for a text that is there more than once.
	From *int
}

// Locate finds a quote. Without From it has to be there exactly once, in the
// text that the caller may change.
func (c *Call) Locate(doc vault.Document, q Quote) (Span, error) {
	text := doc.Text
	spans := c.Changes.Editable(doc.ID)
	if spans == nil {
		spans = []Span{{0, len(text)}}
	}
	if q.Text == "" {
		if text != "" {
			return Span{}, problem("text_mismatch", "The old text can be empty only in an empty file. Quote the text next to the place.")
		}
		return Span{}, nil
	}
	if !strings.Contains(text, q.Text) {
		if stripped, changed := stripLeakedAnchors(text, splitDocLines(text), q.Text); changed && stripped != "" {
			q.Text = stripped
		}
	}
	q.Text = asWritten(text, q.Text)
	if q.From != nil {
		start, ok := offset.Bytes(text, *q.From)
		if !ok {
			return Span{}, problem("invalid_offset", "from is outside the note or inside a character.")
		}
		at := strings.Index(text[start:], q.Text)
		if at < 0 {
			if hints, total := matchHints(text, spans, q.Text); len(hints) > 0 {
				details := Fields{"matches": hints}
				if total > len(hints) {
					details["totalMatches"] = total
				}
				return Span{}, &Problem{
					Code:    "text_mismatch",
					Message: "This text is not there after from, but appears earlier (see matches).",
					Details: details,
				}
			}
			if closest, ok := closestSnippet(text, spans, q.Text); ok {
				return Span{}, &Problem{
					Code:    "text_mismatch",
					Message: "This text is not there after from. See closest for what is actually in the file.",
					Details: Fields{"closest": closest},
				}
			}
			return Span{}, problem("text_mismatch", "This text is not there after from. Read it again and copy it exactly.")
		}
		found := Span{start + at, start + at + len(q.Text)}
		if !within(spans, found) {
			return Span{}, errOutside
		}
		return whole(text, found)
	}
	var found []Span
	for _, s := range spans {
		part := text[s.From:s.To]
		at := strings.Index(part, q.Text)
		if at < 0 {
			continue
		}
		found = append(found, Span{s.From + at, s.From + at + len(q.Text)})
		if at != strings.LastIndex(part, q.Text) {
			found = append(found, Span{})
		}
	}
	switch {
	case len(found) == 1:
		return whole(text, found[0])
	case len(found) > 1:
		hints, total := matchHints(text, spans, q.Text)
		details := Fields{"matches": hints}
		if total > len(hints) {
			details["totalMatches"] = total
		}
		return Span{}, &Problem{
			Code:    "text_mismatch",
			Message: "This text is there more than once. Give one of the from offsets in matches, or quote more of the text around it.",
			Details: details,
		}
	case strings.Contains(text, q.Text):
		return Span{}, errOutside
	}
	if closest, ok := closestSnippet(text, spans, q.Text); ok {
		return Span{}, &Problem{
			Code:    "text_mismatch",
			Message: "This text is not there. See closest for what is actually in the file, or read it again.",
			Details: Fields{"closest": closest},
		}
	}
	return Span{}, problem("text_mismatch", "This text is not there. Read the file again and copy it exactly, with its spaces and line breaks.")
}

func whole(text string, s Span) (Span, error) {
	if !offset.Boundary(text, s.From) || !offset.Boundary(text, s.To) {
		return Span{}, problem("text_mismatch", "This text starts or ends inside a character or a line break.")
	}
	return s, nil
}

// digest is the lowercase hexadecimal SHA-256.
func digest(v string) string {
	sum := sha256.Sum256([]byte(v))
	return hex.EncodeToString(sum[:])
}

// newID is the same when a call is repeated.
func newID(kind, seed string) string { return digest(kind + ":" + seed)[:32] }
