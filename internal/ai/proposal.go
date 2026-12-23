package ai

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"slices"
	"strings"

	"folio/internal/textpos"
	"folio/internal/vault"
)

var applyEdits = tool{
	toolSpec: toolSpec{
		Name:        "apply_edits",
		Description: "Call alone, once, with all changes to the supplied editable regions. The editor applies validated edits atomically. Include a brief Markdown summary in reply, at most 4096 UTF-8 bytes.",
		Parameters: jsontext.Value(`{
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
}`),
	},
	activity: "Checking changes…",
	propose:  (*work).applyEdits,
}

type change struct {
	Layout      *BlockLayout `json:"layout,omitempty"`
	RegionID    string       `json:"regionId"`
	Expected    *string      `json:"expected"`
	Replacement *string      `json:"replacement"`
}

var errPatch = errors.New("The AI returned an invalid or ambiguous edit. Nothing was applied. Try a narrower selection.")

func (w *work) applyEdits(args string) (RunEvent, error) {
	reply, edits, err := validate(w.regions, args)
	if err != nil {
		return RunEvent{}, err
	}
	return RunEvent{Reply: reply, Edits: edits}, checkSize(int64(len(w.Text)), edits)
}

// checkSize refuses edits that would make a note larger than the vault accepts.
func checkSize(size int64, edits []ProposedEdit) error {
	for _, edit := range edits {
		size += int64(len(edit.Replacement) - len(edit.Expected))
	}
	if size > vault.MaxNoteBytes {
		return errBudget
	}
	return nil
}

// The most edits in one proposal.
const maxEdits = 128

func validate(regions map[string]*region, response string) (string, []ProposedEdit, error) {
	var p struct {
		Edits *[]change `json:"edits"`
		Reply string    `json:"reply"`
	}
	if json.Unmarshal([]byte(response), &p, json.RejectUnknownMembers(true)) != nil || p.Edits == nil || len(*p.Edits) > maxEdits || strings.TrimSpace(p.Reply) == "" {
		return "", nil, errPatch
	}
	edits, err := resolve(regions, *p.Edits)
	if err != nil {
		return "", nil, err
	}
	return summary(p.Reply), edits, nil
}

// Resolve each excerpt within its issued region. Check overlaps in absolute
// UTF-16 coordinates, including edits made via different reads of the same text.
func resolve(regions map[string]*region, changes []change) ([]ProposedEdit, error) {
	var edits []ProposedEdit
	layoutOnly := len(changes) > 0 && changes[0].Layout != nil
	for _, c := range changes {
		r := regions[c.RegionID]
		if r == nil || c.Expected == nil || (c.Layout != nil) != layoutOnly || (c.Replacement != nil) == layoutOnly {
			return nil, errPatch
		}
		old := *c.Expected
		replacement := old
		if c.Layout != nil {
			if !c.Layout.valid() || strings.TrimSpace(old) == "" {
				return nil, errPatch
			}
		} else {
			replacement = *c.Replacement
			if strings.ContainsRune(replacement, 0) {
				return nil, errPatch
			}
		}
		at := strings.Index(r.Text, old)
		if at < 0 || at != strings.LastIndex(r.Text, old) || !boundary(r.Text, at) || !boundary(r.Text, at+len(old)) {
			return nil, errPatch
		}
		if old == replacement && c.Layout == nil {
			continue
		}
		start := r.from + textpos.Units(r.Text[:at])
		edits = append(edits, ProposedEdit{Layout: c.Layout, From: start, To: start + textpos.Units(old), Expected: old, Replacement: replacement})
	}
	slices.SortFunc(edits, func(a, b ProposedEdit) int { return a.From - b.From })
	for i := 1; i < len(edits); i++ {
		if edits[i].From < edits[i-1].To || edits[i].From == edits[i-1].From {
			return nil, errPatch
		}
	}
	return edits, nil
}

// A long summary is no reason to lose the changes it describes.
func summary(reply string) string {
	const limit = 4096
	if len(reply) <= limit {
		return reply
	}
	return left(reply, limit-len("…")) + "…"
}
