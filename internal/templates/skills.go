package templates

import (
	"cmp"
	"path"
	"slices"
	"strings"
	"time"

	"folio/internal/links"
	"folio/internal/vault"
	"go.yaml.in/yaml/v4"
)

const (
	skillFolder    = "Skills"
	skillEntryFile = "skill.md"
)

// Skill is a reusable instruction in the Skills folder at the root of the vault:
// either a single note (Skills/Meeting notes.md) or a folder whose entry note is
// Skill.md (case-insensitive, e.g. Skills/Literature review/SKILL.md) with
// optional companion files beside it. If both have the same name, only the folder counts.
// web/src/vault/skills.ts has the same rules.
type Skill struct {
	ID string
	// Name is the path below Skills without .md (for a single note) or the folder
	// path below Skills (for a folder skill).
	Name string
	// Title is the short display name (the last segment of Name).
	Title string
	// Path is the vault path of the skill note itself.
	Path string
	// Dir is the vault path of the skill folder, or empty for a single-note skill.
	Dir         string
	Description string
	// Folders limits automatic activation to these folders and their subfolders.
	// Empty (or containing "/") means every folder in the vault.
	Folders []string
	// Manual keeps the model from loading the skill automatically; the owner can
	// still invoke it explicitly with /.
	Manual bool
	// Servers are MCP servers declared in frontmatter.
	Servers []string
	// Files are companion vault paths inside Dir for a folder skill, sorted.
	Files []string
	// Blanks are {{blank}} placeholders in the body, for MCP prompts/list.
	Blanks []string

	text string
}

// IsSkill tells whether a path is inside the Skills folder.
func IsSkill(name string) bool { return in(skillFolder, name) }

// HoldsSkills tells whether a path is the Skills folder or anything inside it.
func HoldsSkills(name string) bool {
	return strings.EqualFold(name, skillFolder) || IsSkill(name)
}

// IsSkillEntry tells whether a path is a Skill.md entry note inside Skills.
func IsSkillEntry(name string) bool {
	return IsSkill(name) && strings.EqualFold(path.Base(name), skillEntryFile)
}

// SkillFolder returns the Skills folder name as it exists in the vault, or "Skills".
func SkillFolder(notes Notes) string {
	return rootFolder(notes, skillFolder)
}

// rootFolder is a folder at the root of the vault as it is written there, also before there is one.
func rootFolder(notes Notes, name string) string {
	tree, _ := notes.Tree()
	for _, e := range tree {
		if e.Kind == vault.KindFolder && !e.Deleted && strings.EqualFold(e.Path, name) {
			return e.Path
		}
	}
	return name
}

// Skills returns every skill in the vault, sorted by Name.
func Skills(notes Notes) []Skill {
	tree, _ := notes.Tree()
	var live []vault.Entry
	for _, e := range tree {
		if !e.Deleted && IsSkill(e.Path) {
			live = append(live, e)
		}
	}
	// Find folder skills: folders inside Skills/ that contain Skill.md / SKILL.md.
	// Shallower skill folders claim everything nested inside them as companion files.
	type entryDir struct {
		dir   string
		entry vault.Entry
	}
	var candidates []entryDir
	for _, e := range live {
		if e.Kind == vault.KindNote && IsSkillEntry(e.Path) {
			dir := path.Dir(e.Path)
			// Only folders below Skills/ (not Skills/Skill.md itself, which is a regular note).
			if IsSkill(dir) {
				candidates = append(candidates, entryDir{dir: dir, entry: e})
			}
		}
	}
	slices.SortFunc(candidates, func(a, b entryDir) int {
		if d := cmp.Compare(strings.Count(a.dir, "/"), strings.Count(b.dir, "/")); d != 0 {
			return d
		}
		return cmp.Compare(links.Fold(a.dir), links.Fold(b.dir))
	})
	skillDirs := map[string]vault.Entry{}
	var dirOrder []string
	insideSkillDir := func(p string) (string, bool) {
		folded := links.Fold(p)
		for _, dir := range dirOrder {
			if strings.HasPrefix(folded, links.Fold(dir)+"/") {
				return dir, true
			}
		}
		return "", false
	}
	for _, c := range candidates {
		if _, nested := insideSkillDir(c.dir); nested {
			continue
		}
		skillDirs[c.dir] = c.entry
		dirOrder = append(dirOrder, c.dir)
	}

	// Of a note and a folder with the same name, only the folder is a skill. It has more in it.
	inFolder := map[string]bool{}
	for _, dir := range dirOrder {
		inFolder[links.Fold(dir[len(skillFolder)+1:])] = true
	}
	companions := map[string][]string{}
	var singleNotes []vault.Entry
	for _, e := range live {
		if dir, ok := insideSkillDir(e.Path); ok {
			if e.Kind != vault.KindFolder && e.ID != skillDirs[dir].ID {
				companions[dir] = append(companions[dir], e.Path)
			}
			continue
		}
		if e.Kind == vault.KindNote && !inFolder[links.Fold(nameBelow(skillFolder, e.Path))] {
			singleNotes = append(singleNotes, e)
		}
	}

	var out []Skill
	for _, dir := range dirOrder {
		e := skillDirs[dir]
		doc, err := notes.Read(e.ID)
		if err != nil || doc.Entry != e {
			continue
		}
		files := companions[dir]
		slices.Sort(files)
		name := dir[len(skillFolder)+1:]
		out = append(out, parseSkill(doc, name, dir, files))
	}
	for _, e := range singleNotes {
		doc, err := notes.Read(e.ID)
		if err != nil || doc.Entry != e {
			continue
		}
		out = append(out, parseSkill(doc, nameBelow(skillFolder, e.Path), "", nil))
	}
	slices.SortFunc(out, func(a, b Skill) int {
		return cmp.Compare(links.Fold(a.Name), links.Fold(b.Name))
	})
	return out
}

// nameBelow is the path of a note below a folder without its ending, which can also be .MD.
func nameBelow(folder, note string) string {
	name := note[len(folder)+1:]
	return name[:len(name)-len(path.Ext(name))]
}

func parseSkill(doc vault.Document, name, dir string, files []string) Skill {
	text, header, blanks := instruction(doc.Text)
	return Skill{
		ID:          doc.ID,
		Name:        name,
		Title:       path.Base(name),
		Path:        doc.Path,
		Dir:         dir,
		Description: property(header, "description"),
		Folders:     folders(text),
		Manual:      boolProperty(header, "manual"),
		Servers:     servers(header),
		Files:       files,
		Blanks:      blanks,
		text:        text,
	}
}

// Description returns the trimmed value of the frontmatter property description,
// or empty when absent or not a scalar.
func Description(text string) string {
	text = strings.TrimPrefix(text, "\uFEFF")
	start := links.Frontmatter(text)
	return property(fields(text[:start]), "description")
}

// AutoTrigger tells whether the model may load this skill on its own.
func (s Skill) AutoTrigger() bool {
	return s.Description != "" && !s.Manual
}

// AppliesTo tells whether the skill applies to any of the given vault paths
// (notes or folders). A skill without folder restrictions applies everywhere.
func (s Skill) AppliesTo(targets ...string) bool {
	if len(s.Folders) == 0 {
		return true
	}
	for _, f := range s.Folders {
		trimmed := strings.Trim(f, "/")
		if trimmed == "" {
			return true
		}
		prefix := links.Fold(trimmed) + "/"
		for _, target := range targets {
			t := strings.Trim(target, "/")
			if t == "" {
				continue
			}
			inside := links.Fold(t) + "/"
			if strings.HasPrefix(inside, prefix) {
				return true
			}
		}
	}
	return false
}

// FindSkill matches a skill by Name, Path, or unambiguous Title (case- and NFC-insensitive).
func FindSkill(list []Skill, query string) (Skill, bool) {
	q := strings.TrimPrefix(strings.TrimSpace(query), "/")
	if q == "" {
		return Skill{}, false
	}
	qf := links.Fold(q)
	for _, s := range list {
		if s.Name == q {
			return s, true
		}
	}
	for _, s := range list {
		if links.Fold(s.Name) == qf || links.Fold(s.Path) == qf || (s.Dir != "" && links.Fold(s.Dir) == qf) {
			return s, true
		}
	}
	var byTitle []Skill
	for _, s := range list {
		if links.Fold(s.Title) == qf {
			byTitle = append(byTitle, s)
		}
	}
	if len(byTitle) == 1 {
		return byTitle[0], true
	}
	return Skill{}, false
}

// Text returns the skill's body with frontmatter removed, relative links relocated
// to the target note path (or vault root when to is empty), automatic {{date}}/{{time}}/{{title}}
// expanded, and optional blank values filled.
func (s Skill) Text(notes Notes, to, pageTitle string, values map[string]string, now time.Time) string {
	if to == "" {
		to = "Message.md"
	}
	text := notes.Relocate(s.text, s.Path, to)
	text = fillWords(text[links.Frontmatter(text):], pageTitle, now, nil)
	if len(values) > 0 {
		text = blank.ReplaceAllStringFunc(text, func(match string) string {
			if value := strings.TrimSpace(values[blank.FindStringSubmatch(match)[1]]); value != "" {
				return value
			}
			return match
		})
	}
	return strings.TrimSpace(text)
}

// property is the value of a field with one value.
func property(fields []*yaml.Node, name string) string {
	if n := value(fields, name); n != nil && n.Kind == yaml.ScalarNode && n.Tag != "!!null" {
		return strings.TrimSpace(n.Value)
	}
	return ""
}

func boolProperty(fields []*yaml.Node, name string) bool {
	n := value(fields, name)
	return n != nil && n.Kind == yaml.ScalarNode && n.Tag == "!!bool" && strings.EqualFold(n.Value, "true")
}

func value(fields []*yaml.Node, name string) *yaml.Node {
	for i := 0; i+1 < len(fields); i += 2 {
		if fields[i].Value == name {
			return fields[i+1]
		}
	}
	return nil
}
