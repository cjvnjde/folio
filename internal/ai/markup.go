package ai

import (
	"encoding/json/jsontext"
	"strings"

	"folio/internal/templates"
	"folio/internal/vault"
)

const markupPolicy = ` "now" in the user JSON is the owner's current local date and time.
Tags: write #name in the text, or list names without # in the tags property (tags: [trip, family]). A name has letters of any language, digits, emoji, _ and -, and not only digits. #trip/hiking is a tag inside #trip, and #trip finds it too. Case makes no difference. Call list_tags before adding tags and reuse the owner's tags where they fit. Find tagged notes with search_vault's tag. Write tags in replies as plain #name, never in backticks, so that the owner can click them. Link the notes you name in a reply by their path from the root of the vault: [Porto in June](/Trips/Porto%20in%20June.md). To show a visible #word that is not a tag, write \#word.
Templates: a template is an ordinary note in the Templates folder at the root of the vault. {{Where to?}} in it is a blank for the owner to fill in. Folio replaces {{date}}, {{time}} and {{title}} by itself; a Day.js format is optional, as in {{date:D MMMM YYYY}}. The property folder: Trips makes new notes in that folder and its subfolders start from the template; use a list for several folders or / for the whole vault. To make a template, create a note in the folder that list_templates returns, with short descriptive blanks for what changes each time.
Before you create a note outside that folder, call fill_template with the new note's path. Omit template to get the one set for its folder, or name the one the owner asks for. When it returns text, start the note from exactly that text. Do the same to fill the current page from a template. Then go through its blanks one by one. Replace each one that the instruction or context answers: for a page about a weekend in Porto, {{Where to?}} becomes Porto. Leave every other {{blank}} exactly as it is for the owner to fill in. Never invent values. `

var listTags = jsontext.Value(`{"type":"function","function":{"name":"list_tags","description":"List the tags in use with their number of notes. Pass next for another page.","parameters":{"type":"object","properties":{"offset":{"type":"integer","minimum":0}},"additionalProperties":false}}}`)
var listTemplates = jsontext.Value(`{"type":"function","function":{"name":"list_templates","description":"List the owner's templates with their blanks and the folders whose new notes start from them. Pass next for another page.","parameters":{"type":"object","properties":{"offset":{"type":"integer","minimum":0}},"additionalProperties":false}}}`)
var fillTemplate = jsontext.Value(`{"type":"function","function":{"name":"fill_template","description":"Get the Markdown a note starts with, from a template with the date, time, title and links filled in for that note. Changes nothing by itself.","parameters":{"type":"object","required":["path"],"properties":{"path":{"type":"string","description":"Path of the note that gets the text, also when it does not exist yet."},"template":{"type":"string","description":"Exact path of a template. Omit it for the one set for the note's folder."}},"additionalProperties":false}}}`)

const templateBytes = 24 << 10

func (w *work) markupResult(call toolCall) (any, error) {
	if call.Function.Name == "fill_template" {
		var q struct {
			Path     string `json:"path"`
			Template string `json:"template"`
		}
		if err := arguments(call.Function.Arguments, &q); err != nil {
			return nil, err
		}
		if !vault.ValidPath(q.Path) {
			return nil, mistake("Use a path from the root of the vault, such as Trips/Porto.md.")
		}
		return w.fillTemplate(q.Path, q.Template)
	}
	var page struct {
		Offset int `json:"offset"`
	}
	if err := arguments(call.Function.Arguments, &page); err != nil {
		return nil, err
	}
	if page.Offset < 0 {
		return nil, mistake("Pass next unchanged.")
	}
	result := map[string]any{}
	if call.Function.Name == "list_tags" {
		type use struct {
			Name  string `json:"name"`
			Notes int    `json:"notes"`
		}
		all := w.docs.Tags()
		uses := []use{}
		for ; page.Offset < len(all) && len(uses) < 200; page.Offset++ {
			uses = append(uses, use{all[page.Offset].Name, len(all[page.Offset].Notes)})
		}
		if result["tags"] = uses; page.Offset < len(all) {
			result["next"] = page
		}
		return result, nil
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
	result["folder"], result["templates"] = templates.Folder(w.docs), list
	if page.Offset < len(all) {
		result["next"] = page
	}
	return result, nil
}

func (w *work) templates() []templates.Template {
	return templates.List(w.docs, func(string) bool { return true })
}

func (w *work) fillTemplate(path, name string) (map[string]string, error) {
	var found templates.Template
	list := w.templates()
	if name == "" {
		t, ok := templates.For(list, path)
		if !ok {
			return map[string]string{"result": "No template is set for this folder. Write the note without one."}, nil
		}
		found = t
	} else {
		for _, t := range list {
			if t.Path == name || strings.EqualFold(t.Path, name) && found.ID == "" {
				found = t
			}
		}
		if found.ID == "" {
			return nil, mistake("Template not found. Check the exact path with list_templates.")
		}
	}
	text := found.Text(w.docs, path, w.now)
	if len(text) > templateBytes {
		return map[string]string{"template": found.Path, "error": "This template is too long to use here. The owner can choose it on an empty page or in the / menu."}, nil
	}
	return map[string]string{"template": found.Path, "text": text}, nil
}
