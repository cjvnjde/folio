package ai

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"path"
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
	if json.Unmarshal([]byte(args), &p, json.RejectUnknownMembers(true)) != nil || strings.TrimSpace(p.Reply) == "" || len(p.Edits) > 128 || len(p.Files) > 32 {
		return RunEvent{}, errPatch
	}
	out := RunEvent{Reply: summary(p.Reply)}
	groups := map[string][]change{}
	entries := map[string]vault.Entry{}
	regions := map[string]*region{}
	var order []string
	for _, c := range p.Edits {
		if c.Layout != nil {
			return RunEvent{}, errPatch
		}
		id := w.DocumentID
		r := w.regions[c.RegionID]
		if other, ok := w.foreign[c.RegionID]; ok {
			id, r = other.entry.ID, other.region
			if e, exists := w.docs.Lookup(id); !exists || e != other.entry {
				return RunEvent{}, errSnapshot
			}
			entries[id] = other.entry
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
	for _, id := range order {
		changes := groups[id]
		_, edits, err := validateChanges(regions, proposal{Reply: p.Reply, Edits: &changes})
		if err != nil {
			return RunEvent{}, err
		}
		if id == w.DocumentID {
			if err := checkSize(int64(len(*w.Text)), edits); err != nil {
				return RunEvent{}, err
			}
			out.Edits = edits
			continue
		}
		if len(edits) == 0 {
			continue
		}
		e := entries[id]
		if err := checkSize(e.Size, edits); err != nil {
			return RunEvent{}, err
		}
		out.Actions = append(out.Actions, VaultAction{FileChange: FileChange{Kind: "edit", Path: e.Path}, Entry: &e, Edits: edits})
	}
	// Match move sources by their original paths, but check destinations
	// against the tree as it will look after each preceding operation.
	tree, _ := w.docs.Tree()
	paths := map[string]vault.Entry{}
	location := map[string]string{}
	for _, e := range tree {
		if !e.Deleted {
			paths[e.Path] = e
			location[e.Path] = e.Path
		}
	}
	moved := map[string]bool{}
	for _, f := range p.Files {
		if !vault.ValidPath(f.Path) {
			return RunEvent{}, errPatch
		}
		a := VaultAction{FileChange: f}
		dest := f.Path
		kind := vault.KindFolder
		switch f.Kind {
		case "create_note":
			kind = vault.KindNote
			if f.To != "" || f.Text == nil || len(*f.Text) > maxNoteBytes || strings.ContainsRune(*f.Text, 0) {
				return RunEvent{}, errPatch
			}
		case "create_folder":
			if f.To != "" || f.Text != nil {
				return RunEvent{}, errPatch
			}
		case "move":
			source := location[f.Path]
			e := paths[source]
			if e.ID == "" || moved[e.ID] || e.Kind == vault.KindAsset || f.Text != nil || !vault.ValidPath(f.To) || strings.HasPrefix(f.To, source+"/") {
				return RunEvent{}, errPatch
			}
			a.Entry = &e
			moved[e.ID] = true
			dest, kind = f.To, e.Kind
		default:
			return RunEvent{}, errPatch
		}
		if paths[dest].Kind != "" || kind == vault.KindNote && !strings.EqualFold(path.Ext(dest), ".md") {
			return RunEvent{}, errPatch
		}
		for parent := path.Dir(dest); parent != "."; parent = path.Dir(parent) {
			if e, exists := paths[parent]; exists {
				if e.Kind != vault.KindFolder {
					return RunEvent{}, errPatch
				}
				break
			}
			paths[parent] = vault.Entry{Kind: vault.KindFolder}
		}
		if a.Entry == nil {
			paths[dest] = vault.Entry{Kind: kind}
		} else {
			source := location[f.Path]
			delete(paths, source)
			location[f.Path], paths[dest] = dest, *a.Entry
			if kind == vault.KindFolder {
				for old, child := range paths {
					if !strings.HasPrefix(old, source+"/") {
						continue
					}
					next := dest + old[len(source):]
					if !vault.ValidPath(next) {
						return RunEvent{}, errPatch
					}
					delete(paths, old)
					paths[next] = child
					if child.ID != "" {
						location[child.Path] = next
					}
				}
			}
		}
		out.Actions = append(out.Actions, a)
	}
	return out, nil
}
