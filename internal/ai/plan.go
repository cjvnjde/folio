package ai

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"strings"

	"folio/internal/vault"
)

var updateVault = tool{
	toolSpec: toolSpec{
		Name:        "update_vault",
		Description: "Submit all requested workspace changes together. Edits precede file operations. For create_note provide path ending in .md and text. For create_folder provide path. For move or rename provide existing path and full destination path in to. Attachments cannot be moved. Never overwrite.",
		Parameters: jsontext.Value(`{"type":"object","required":["reply"],"additionalProperties":false,"properties":{
 "reply":{"type":"string","description":"Brief Markdown summary, at most 4096 UTF-8 bytes."},
 "edits":{"type":"array","maxItems":128,"items":{"type":"object","required":["regionId","expected","replacement"],"additionalProperties":false,"properties":{"regionId":{"type":"string"},"expected":{"type":"string","description":"Exact unique excerpt from the region, empty only for an empty note."},"replacement":{"type":"string"}}}},
 "files":{"type":"array","maxItems":32,"items":{"type":"object","required":["kind","path"],"additionalProperties":false,"properties":{"kind":{"type":"string","enum":["create_note","create_folder","move"]},"path":{"type":"string"},"to":{"type":"string"},"text":{"type":"string"}}}}
}}`),
	},
	activity: "Checking changes…",
	offered:  inChat,
	propose:  (*work).plan,
}

// A plan is a proposal for the browser. This service never mutates the vault.
func (w *work) plan(args string) (RunEvent, error) {
	var p struct {
		Reply string       `json:"reply"`
		Edits []change     `json:"edits"`
		Files []FileChange `json:"files"`
	}
	if json.Unmarshal([]byte(args), &p, json.RejectUnknownMembers(true)) != nil || strings.TrimSpace(p.Reply) == "" || len(p.Edits) > maxEdits || len(p.Files) > 32 {
		return RunEvent{}, errPatch
	}
	final, err := w.planEdits(p.Edits)
	if err != nil {
		return RunEvent{}, err
	}
	tree, _ := w.docs.Tree()
	files, err := planFiles(tree, p.Files, w.canvasActions()...)
	if err != nil {
		return RunEvent{}, err
	}
	final.Reply, final.Actions = summary(p.Reply), append(final.Actions, files...)
	return final, nil
}

// planEdits separates the changes of the current page from those of other
// notes, which become one action for each note.
func (w *work) planEdits(changes []change) (RunEvent, error) {
	groups := map[string][]change{} // by note ID
	others := map[string]vault.Entry{}
	regions := map[string]*region{}
	var order []string
	for _, c := range changes {
		if c.Layout != nil {
			return RunEvent{}, errPatch
		}
		id, r := w.DocumentID, w.regions[c.RegionID]
		if other, ok := w.foreign[c.RegionID]; ok {
			id, r = other.entry.ID, other.region
			if now, exists := w.docs.Lookup(id); !exists || now != other.entry {
				return RunEvent{}, errSnapshot
			}
			others[id] = other.entry
		}
		if r == nil {
			return RunEvent{}, errPatch
		}
		regions[c.RegionID] = r
		if groups[id] == nil {
			order = append(order, id)
		}
		groups[id] = append(groups[id], c)
	}
	var out RunEvent
	for _, id := range order {
		edits, err := resolve(regions, groups[id])
		if err != nil {
			return RunEvent{}, err
		}
		entry, other := others[id]
		size := int64(len(w.Text))
		if other {
			size = entry.Size
		}
		if err := checkSize(size, edits); err != nil {
			return RunEvent{}, err
		}
		if !other {
			out.Edits = edits
		} else if len(edits) > 0 {
			out.Actions = append(out.Actions, VaultAction{FileChange: FileChange{Kind: ChangeKindEdit, Path: entry.Path}, Entry: &entry, Edits: edits})
		}
	}
	return out, nil
}

// planFiles checks each change against the vault as the changes before it
// will leave it.
func planFiles(tree []vault.Entry, changes []FileChange, before ...VaultAction) ([]VaultAction, error) {
	staged := stage(tree)
	for _, action := range before {
		if action.Kind == ChangeKindCreateCanvas {
			staged.create(action.Path, vault.KindAsset)
		}
	}
	var actions []VaultAction
	for _, f := range changes {
		action := VaultAction{FileChange: f}
		var ok bool
		switch f.Kind {
		case ChangeKindCreateNote:
			ok = f.To == "" && f.Text != nil && len(*f.Text) <= vault.MaxNoteBytes && !strings.ContainsRune(*f.Text, 0) &&
				staged.create(f.Path, vault.KindNote)
		case ChangeKindCreateFolder:
			ok = f.To == "" && f.Text == nil && staged.create(f.Path, vault.KindFolder)
		case ChangeKindMove:
			var entry vault.Entry
			entry, ok = staged.move(f.Path, f.To)
			ok = ok && f.Text == nil
			action.Entry = &entry
		}
		if !ok {
			return nil, errPatch
		}
		actions = append(actions, action)
	}
	return actions, nil
}
