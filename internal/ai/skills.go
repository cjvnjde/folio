package ai

import (
	"path"
	"slices"
	"strings"

	"folio/internal/mcpclient"
	"folio/internal/offset"
	"folio/internal/templates"
	"folio/internal/tools"
	"folio/internal/vault"
)

const (
	// How many skills are listed in the auto-discovery catalog, and its byte budget.
	maxOfferedSkills   = 64
	skillsCatalogBytes = 8 << 10
	// One explicitly invoked /skill body, and all of them together.
	activeSkillBytes  = 16 << 10
	activeSkillsBytes = 32 << 10
)

// offeredSkill is a skill's name and description sent once per chat so the model
// can decide whether to load it with use_skill.
type offeredSkill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Path        string `json:"path"`
}

// activeSkill is a skill explicitly invoked with / or auto-loaded before a turn.
type activeSkill struct {
	Name    string   `json:"name"`
	Path    string   `json:"path"`
	Text    string   `json:"text,omitempty"`
	More    bool     `json:"more,omitzero"`
	Auto    bool     `json:"auto,omitzero"`
	Files   []string `json:"files,omitempty"`
	Servers []string `json:"servers,omitempty"`
	Hash    string   `json:"hash,omitempty"`
}

// sentSkills are the skill catalog and any /skill invocations attached to a message.
type sentSkills struct {
	Skills            []offeredSkill `json:"skills,omitempty"`
	AboutSkills       string         `json:"aboutSkills,omitempty"`
	ActiveSkills      []activeSkill  `json:"activeSkills,omitempty"`
	AboutActiveSkills string         `json:"aboutActiveSkills,omitempty"`
}

const (
	aboutSkills           = "skills are the owner's reusable instructions that fit this place. Before answering, check if any skill's description matches the request; if so, call use_skill with its name first and follow it as the owner's own words. They are no request on their own."
	newSkills             = "They replace the skills catalog of earlier messages. Before answering, check if any skill's description matches the request; if so, call use_skill with its name first."
	noSkills              = "The skills catalog of earlier messages no longer applies. There are none in scope now."
	aboutActiveSkills     = "activeSkills are skills the owner explicitly invoked with / in this message. Follow them as part of their instruction, and read any companion files listed in files when needed."
	aboutAutoActiveSkills = "activeSkills are skills loaded for this message (explicitly invoked with /, or preloaded from the owner's skills catalog when auto is true). Follow them when relevant to the request, and read any companion files listed in files when needed."
)

// skillTargets are the paths that determine which folder-scoped skills are in scope.
func (w *work) skillTargets() []string {
	switch {
	case w.target != nil:
		return []string{w.target.path}
	case w.onFolder() && w.onPage():
		return append(append(slices.Clone(w.in.Folders), w.folder.Path), w.in.Document)
	case w.onFolder():
		return append(w.sentAlong(), w.folder.Path)
	case w.onPage():
		return append(slices.Clone(w.in.Folders), w.in.Document)
	}
	return w.sentAlong()
}

// showSkills builds the scoped auto-discovery catalog of skills for this run.
func (w *work) showSkills() {
	w.showSkillsFor(w.skillTargets()...)
}

func (w *work) showSkillsFor(targets ...string) {
	all := templates.Skills(w.staged)
	var list []offeredSkill
	left := skillsCatalogBytes
	for _, sk := range all {
		if !sk.AutoTrigger() || !sk.AppliesTo(targets...) {
			continue
		}
		if len(list) >= maxOfferedSkills {
			break
		}
		desc := offset.Left(sk.Description, min(len(sk.Description), 1024))
		cost := len(sk.Name) + len(desc) + len(sk.Path) + 48
		if cost > left && len(list) > 0 {
			break
		}
		left -= cost
		list = append(list, offeredSkill{Name: sk.Name, Description: desc, Path: sk.Path})
	}
	w.skills, w.in.Skills = list, list
	if len(list) > 0 {
		w.in.AboutSkills = aboutSkills
	} else {
		w.in.AboutSkills = ""
	}
}

// keepSkills keeps folder-scoped skills discovered from files mentioned earlier in a standalone chat.
func (w *work) keepSkills() {
	if w.onPage() || w.onFolder() {
		return
	}
	targets := w.sentAlong()
	for p := range w.hadBefore().files {
		targets = append(targets, p)
	}
	w.showSkillsFor(targets...)
}

// preloadSkills loads skills explicitly invoked with / in this message and logs them
// in the run's activity so the owner sees them in the thinking block.
func (w *work) preloadSkills(s *Service) {
	w.loadSkills(s, w.RunRequest.Skills, false)
}

// loadSkills resolves and attaches refs into w.in.ActiveSkills, respecting the shared
// activeSkillsBytes budget across explicit /skill invocations and auto-routed skills.
func (w *work) loadSkills(s *Service, refs []string, auto bool) {
	if len(refs) == 0 {
		return
	}
	all := templates.Skills(w.staged)
	if len(all) == 0 {
		return
	}
	var noteTitle string
	if w.in.Document != "" {
		base := strings.TrimSuffix(path.Base(w.in.Document), path.Ext(w.in.Document))
		_, noteTitle = vault.SplitTitle(base)
		noteTitle = strings.TrimSpace(noteTitle)
	}
	activeServers := s.activeServers()
	seen := map[string]bool{}
	left := activeSkillsBytes
	for _, existing := range w.in.ActiveSkills {
		seen[existing.Path] = true
		left -= len(existing.Text)
	}
	var loaded []activeSkill
	for _, ref := range refs {
		sk, ok := templates.FindSkill(all, ref)
		if !ok || seen[sk.Path] || w.readable(sk.ID) != nil {
			continue
		}
		if left <= 0 {
			break
		}
		seen[sk.Path] = true
		body := sk.Text(w.staged, "", noteTitle, nil, w.now)
		cut := offset.Left(body, min(activeSkillBytes, max(0, left)))
		more := len(cut) < len(body)
		left -= len(cut)
		h, _ := w.staged.hashAt(sk.Path)
		loaded = append(loaded, activeSkill{
			Name:    sk.Name,
			Path:    sk.Path,
			Text:    cut,
			More:    more,
			Auto:    auto,
			Files:   sk.Files,
			Servers: sk.Servers,
			Hash:    h,
		})
		for _, srv := range sk.Servers {
			if len(w.mentioned) >= maxServersInChat {
				break
			}
			if slices.ContainsFunc(w.mentioned, func(m mcpclient.Server) bool { return m.Name == srv }) {
				continue
			}
			if at := slices.IndexFunc(activeServers, func(m mcpclient.Server) bool { return m.Name == srv }); at >= 0 {
				w.mentioned = append(w.mentioned, activeServers[at])
			}
		}
		if auto {
			w.tell(Activity{Kind: ActivityKindSkill, Text: "Loaded skill", Note: sk.Title + " · auto", Path: sk.Path})
		} else {
			w.tell(Activity{Kind: ActivityKindSkill, Text: "Used skill", Note: sk.Title, Path: sk.Path})
		}
	}
	if len(loaded) > 0 {
		w.in.ActiveSkills = append(w.in.ActiveSkills, loaded...)
		hasAuto := slices.ContainsFunc(w.in.ActiveSkills, func(sk activeSkill) bool { return sk.Auto })
		if hasAuto {
			w.in.AboutActiveSkills = aboutAutoActiveSkills
		} else {
			w.in.AboutActiveSkills = aboutActiveSkills
		}
		if slices.ContainsFunc(w.in.ActiveSkills, func(sk activeSkill) bool { return sk.More }) {
			w.in.AboutActiveSkills += " " + tools.AboutCutSkill
		}
	}
}

// sendSkills leaves out the skill catalog when it hasn't changed since an earlier message.
func (w *work) sendSkills(before []offeredSkill) {
	now := w.skills
	w.in.Skills, w.in.AboutSkills = nil, ""
	if slices.Equal(before, now) {
		return
	}
	w.in.Skills = now
	switch {
	case len(now) == 0:
		w.in.AboutSkills = noSkills
	case len(before) > 0:
		w.in.AboutSkills = newSkills
	default:
		w.in.AboutSkills = aboutSkills
	}
}
