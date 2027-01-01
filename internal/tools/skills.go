package tools

import (
	"path"
	"strings"

	"folio/internal/offset"
	"folio/internal/templates"
	"folio/internal/vault"
)

type skillArgs struct {
	Name string `json:"name,omitempty" jsonschema:"Skill name or path; omit to list"`
}

// A skill note longer than this is cut, with AboutCutSkill beside it.
const skillBytes = 32 << 10

// AboutCutSkill goes with the start of a skill that is too long to be sent at once.
const AboutCutSkill = "A skill with more is only the start of its note. Call read with its path for the other lines before you follow it."

var useSkill = Define(Tool{
	Name:        "use_skill",
	Description: "Load a skill from Skills/, or omit name to list skills.",
	Activity:    "Loading skill…", Did: "Loaded skill", Needs: []Scope{Read},
}, func(c *Call, in skillArgs) (Fields, error) {
	all := templates.Skills(c.Files)
	if strings.TrimSpace(in.Name) == "" {
		list := make([]Fields, 0, len(all))
		for _, s := range all {
			item := Fields{"name": s.Name, "path": s.Path}
			if s.Description != "" {
				item["description"] = s.Description
			}
			if len(s.Folders) > 0 {
				item["folder"] = s.Folders
			}
			if s.Manual {
				item["manual"] = true
			}
			if len(s.Files) > 0 {
				item["files"] = s.Files
			}
			list = append(list, item)
		}
		out := Fields{"skills": list}
		if folder := templates.SkillFolder(c.Files); Inside(c.Folder, folder) {
			out["folder"] = folder
		}
		return out, nil
	}
	found, ok := templates.FindSkill(all, in.Name)
	if !ok {
		names := make([]string, 0, len(all))
		for _, s := range all {
			names = append(names, s.Name)
		}
		msg := "Skill not found."
		if len(names) > 0 {
			msg += " Available: " + strings.Join(names, ", ") + "."
		} else {
			msg += " There are no skills in " + templates.SkillFolder(c.Files) + " yet."
		}
		return nil, problem("not_found", msg)
	}
	var noteTitle string
	if c.Note != "" {
		if e, ok := c.Files.Lookup(c.Note); ok && !e.Deleted {
			base := strings.TrimSuffix(path.Base(e.Path), path.Ext(e.Path))
			_, noteTitle = vault.SplitTitle(base)
		}
	}
	text := found.Text(c.Files, "", strings.TrimSpace(noteTitle), nil, c.Now)
	more := false
	if c.Limits.Read > 0 {
		if limit := min(c.Limits.Read, skillBytes); len(text) > limit {
			text = offset.Left(text, limit)
			more = true
		}
	}
	out := Fields{"name": found.Name, "title": found.Title, "path": found.Path, "text": text}
	if more {
		out["more"] = true
		out["aboutMore"] = AboutCutSkill
	}
	if len(found.Files) > 0 {
		out["files"] = found.Files
	}
	if len(found.Servers) > 0 {
		out["servers"] = found.Servers
	}
	return out, nil
})
