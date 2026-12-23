package ai

import (
	"context"
	"encoding/json/jsontext"
	"strings"

	"folio/internal/templates"
	"folio/internal/vault"
)

var listTags = tool{
	toolSpec: toolSpec{
		Name:        "list_tags",
		Description: "List the tags in use with their number of notes. Pass next for another page.",
		Parameters:  offsetParameters,
	},
	activity: "Reading tags…",
	lookup:   (*work).listTags,
}

var listTemplates = tool{
	toolSpec: toolSpec{
		Name:        "list_templates",
		Description: "List the owner's templates with their blanks and the folders whose new notes start from them. Pass next for another page.",
		Parameters:  offsetParameters,
	},
	activity: "Reading templates…",
	lookup:   (*work).listTemplates,
}

var fillTemplate = tool{
	toolSpec: toolSpec{
		Name:        "fill_template",
		Description: "Get the Markdown a note starts with, from a template with the date, time, title and links filled in for that note. Changes nothing by itself.",
		Parameters: jsontext.Value(`{
  "type":"object","required":["path"],"additionalProperties":false,
  "properties":{
    "path":{"type":"string","description":"Path of the note that gets the text, also when it does not exist yet."},
    "template":{"type":"string","description":"Exact path of a template. Omit it for the one set for the note's folder."}
  }
}`),
	},
	activity: "Reading templates…",
	lookup:   (*work).fillTemplate,
}

const templateBytes = 24 << 10

func (w *work) listTags(_ context.Context, args string) (any, error) {
	var page struct {
		Offset int `json:"offset"`
	}
	if err := arguments(args, &page); err != nil {
		return nil, err
	}
	if page.Offset < 0 {
		return nil, mistake("Pass next unchanged.")
	}
	type use struct {
		Name  string `json:"name"`
		Notes int    `json:"notes"`
	}
	all := w.docs.Tags()
	uses := []use{}
	for ; page.Offset < len(all) && len(uses) < 200; page.Offset++ {
		uses = append(uses, use{all[page.Offset].Name, len(all[page.Offset].Notes)})
	}
	result := map[string]any{"tags": uses}
	if page.Offset < len(all) {
		result["next"] = page
	}
	return result, nil
}

func (w *work) listTemplates(_ context.Context, args string) (any, error) {
	var page struct {
		Offset int `json:"offset"`
	}
	if err := arguments(args, &page); err != nil {
		return nil, err
	}
	if page.Offset < 0 {
		return nil, mistake("Pass next unchanged.")
	}
	type template struct {
		Path    string   `json:"path"`
		Folders []string `json:"folders,omitempty"`
		Blanks  []string `json:"blanks,omitempty"`
	}
	all := w.templates()
	list := []template{}
	for ; page.Offset < len(all) && len(list) < 50; page.Offset++ {
		t := all[page.Offset]
		list = append(list, template{t.Path, t.Folders, t.Blanks[:min(len(t.Blanks), 40)]})
	}
	result := map[string]any{"folder": templates.Folder(w.docs), "templates": list}
	if page.Offset < len(all) {
		result["next"] = page
	}
	return result, nil
}

func (w *work) templates() []templates.Template {
	return templates.List(w.docs, func(string) bool { return true })
}

func (w *work) fillTemplate(_ context.Context, args string) (any, error) {
	var q struct {
		Path     string `json:"path"`
		Template string `json:"template"`
	}
	if err := arguments(args, &q); err != nil {
		return nil, err
	}
	if !vault.ValidPath(q.Path) {
		return nil, mistake("Use a path from the root of the vault, such as Trips/Porto.md.")
	}
	var found templates.Template
	list := w.templates()
	if q.Template == "" {
		t, ok := templates.For(list, q.Path)
		if !ok {
			return map[string]string{"result": "No template is set for this folder. Write the note without one."}, nil
		}
		found = t
	} else {
		for _, t := range list {
			if t.Path == q.Template || strings.EqualFold(t.Path, q.Template) && found.ID == "" {
				found = t
			}
		}
		if found.ID == "" {
			return nil, mistake("Template not found. Check the exact path with list_templates.")
		}
	}
	text := found.Text(w.docs, q.Path, w.now)
	if len(text) > templateBytes {
		return map[string]string{"template": found.Path, "error": "This template is too long to use here. The owner can choose it on an empty page or in the / menu."}, nil
	}
	return map[string]string{"template": found.Path, "text": text}, nil
}
