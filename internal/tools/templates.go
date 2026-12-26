package tools

import (
	"time"

	"folio/internal/templates"
	"folio/internal/vault"
)

// What a caller sees is already limited to its folder.
func (c *Call) templates() []templates.Template {
	return templates.List(c.Files, func(string) bool { return true })
}

type templatesArgs struct {
	Offset int `json:"offset,omitempty" jsonschema:"nextOffset of the page before"`
}

var listTemplates = Define(Tool{
	Name:        "list_templates",
	Description: "List the templates with their {{blanks}} and the folders whose new notes start from them. They are ordinary notes in the returned folder: make one with create_note.",
	Activity:    "Reading templates…", Did: "Looked at the templates", Needs: []Scope{Read},
}, func(c *Call, in templatesArgs) (Fields, error) {
	out, err := page("templates", c.templates(), in.Offset, pageSize)
	if folder := templates.Folder(c.Files); err == nil && Inside(c.Folder, folder) {
		out["folder"] = folder
	}
	return out, err
})

type fillArgs struct {
	Path     string `json:"path" jsonschema:"Path of the note that gets the text, also when it does not exist yet"`
	Template string `json:"template,omitempty" jsonschema:"ID or path of a template. Omit it for the one set for the note's folder"`
	Now      string `json:"now,omitempty" jsonschema:"The owner's local time in RFC 3339, if you know it better than Folio"`
}

// A model has to repeat the text to make the note.
const templateBytes = 24 << 10

var fillTemplate = Define(Tool{
	Name:        "fill_template",
	Description: "Get the Markdown that a note starts with, from a template with the date, time, title and links filled in. Changes nothing: pass the text to create_note. The text is empty when no template is set for the folder. Replace a {{blank}} only with what you know, and leave the others for the owner.",
	Activity:    "Reading templates…", Needs: []Scope{Read},
}, func(c *Call, in fillArgs) (Fields, error) {
	to := Place(c.Files, in.Path)
	if !vault.ValidPath(to) || !Inside(c.Folder, to) {
		return nil, problem("invalid_destination", "Use a path from the root of the vault, such as Trips/Porto.md.")
	}
	now := c.Now
	if in.Now != "" {
		var err error
		if now, err = time.Parse(time.RFC3339, in.Now); err != nil {
			return nil, problem("invalid_arguments", "Give now as in 2026-12-22T09:05:00+01:00.")
		}
	}
	list := c.templates()
	found, ok := templates.For(list, to)
	if in.Template != "" {
		e, exists := c.entry(in.Template)
		ok = false
		for _, t := range list {
			if exists && t.ID == e.ID {
				found, ok = t, true
			}
		}
		if !ok {
			return nil, problem("not_found", "Template not found. See list_templates.")
		}
	}
	if !ok {
		return Fields{"text": ""}, nil
	}
	text := found.Text(c.Files, to, now)
	if c.Limits.Text > 0 && len(text) > templateBytes {
		return nil, problem("too_large", "This template is too long to use here. The owner can choose it on an empty page or in the / menu.")
	}
	return Fields{"template": found, "text": text}, nil
})
