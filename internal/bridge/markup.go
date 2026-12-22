package bridge

import (
	"time"

	"folio/internal/templates"
	"folio/internal/vault"
)

// Count only what the grant can see, so a tag never hints at other notes.
func (a access) tags(in listArgs) result {
	folder, ok := a.subfolder(in.Folder)
	if !ok {
		return failure("invalid_folder")
	}
	var uses []result
	for _, tag := range a.store.Tags() {
		notes := 0
		for _, id := range tag.Notes {
			if e, ok := a.store.Lookup(id); ok && !e.Deleted && inside(folder, e.Path) {
				notes++
			}
		}
		if notes > 0 {
			uses = append(uses, result{"name": tag.Name, "notes": notes})
		}
	}
	return page("tags", uses, in.Offset)
}

func (a access) visibleTemplates() []templates.Template {
	return templates.List(a.store, func(path string) bool { return inside(a.folder, path) })
}

type templatesArgs struct {
	Offset int `json:"offset,omitempty" jsonschema:"Start at nextOffset from a previous page"`
}

func (a access) templates(in templatesArgs) result {
	out := page("templates", a.visibleTemplates(), in.Offset)
	if folder := templates.Folder(a.store); out["code"] == nil && inside(a.folder, folder) {
		out["folder"] = folder
	}
	return out
}

type fillArgs struct {
	Path string `json:"path" jsonschema:"Vault-relative path of the note that gets the text, ending in .md"`
	ID   string `json:"templateId,omitempty" jsonschema:"Template from list_templates. Omit it for the one set for the note's folder"`
	Now  string `json:"now,omitempty" jsonschema:"The owner's local time in RFC 3339 for the date and time, by default the server's clock"`
}

func (a access) fillTemplate(in fillArgs) result {
	if !vault.ValidPath(in.Path) || !inside(a.folder, in.Path) {
		return failure("invalid_destination")
	}
	now := time.Now()
	if in.Now != "" {
		var err error
		if now, err = time.Parse(time.RFC3339, in.Now); err != nil {
			return failure("invalid_arguments")
		}
	}
	list := a.visibleTemplates()
	found, ok := templates.For(list, in.Path)
	if in.ID != "" {
		ok = false
		for _, t := range list {
			if t.ID == in.ID {
				found, ok = t, true
			}
		}
		if !ok {
			return failure("not_found")
		}
	}
	if !ok {
		return result{"text": ""}
	}
	return result{"template": found, "text": found.Text(a.store, in.Path, now)}
}
