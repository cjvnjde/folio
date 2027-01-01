package ai

import (
	"context"
	"errors"
	"maps"
	"strings"

	"folio/internal/templates"
	"folio/internal/tools"
	"folio/internal/vault"
)

// followedNotes are what a run follows like the text of its task, at the versions up to which nobody
// but the owner changed it. Anything else that a run follows belongs here too, so that the task
// pauses when somebody else changed it.
type followedNotes struct {
	// Projects are the project notes around the page or folder of the task, by ID.
	Projects map[string]int64 `json:"projects,omitempty"`
	// Skills are all notes in Skills/, by ID.
	Skills map[string]int64 `json:"skills,omitempty"`
	// Note is the page that the task writes to, with the instructions in it.
	Note agreedNote `json:"note,omitzero"`
}

// followedBy is what a task follows now.
func (s *Service) followedBy(t templates.Task) followedNotes {
	tree, _ := s.docs.Tree()
	now := followedNotes{Projects: map[string]int64{}, Skills: map[string]int64{}, Note: s.noteOfTask(t)}
	for _, e := range templates.Projects(tree, t.Writes) {
		now.Projects[e.ID] = e.Revision
	}
	for _, e := range tree {
		if e.Kind == vault.KindNote && !e.Deleted && templates.IsSkill(e.Path) {
			now.Skills[e.ID] = e.Revision
		}
	}
	return now
}

func (f followedNotes) same(as followedNotes) bool {
	return maps.Equal(f.Projects, as.Projects) && maps.Equal(f.Skills, as.Skills) && f.Note.Words == as.Note.Words
}

// changedByOthers tells why a task has to wait, if not all changes since some versions are the
// owner's. Those of the assistant count as theirs unless it has to ask first.
func (s *Service) changedByOthers(t templates.Task, now, since followedNotes) (TaskPause, error) {
	project := func(r vault.Revision) bool { return len(templates.Projects([]vault.Entry{r.Entry}, t.Writes)) > 0 }
	if own, err := s.ownNotes(now.Projects, since.Projects, project); err != nil || !own {
		return TaskPauseProject, err
	}
	skill := func(r vault.Revision) bool { return !r.Deleted && templates.IsSkill(r.Path) }
	if own, err := s.ownNotes(now.Skills, since.Skills, skill); err != nil || !own {
		return TaskPauseSkill, err
	}
	if now.Note.Words != since.Note.Words {
		if own, err := s.ownNote(now.Note, since.Note); err != nil || !own {
			return TaskPauseNote, err
		}
	}
	return "", nil
}

// ownNotes tells whether the owner made all changes of some notes since some versions. Only
// those versions count that the task follows.
func (s *Service) ownNotes(now, since map[string]int64, follows func(vault.Revision) bool) (bool, error) {
	if maps.Equal(now, since) {
		return true, nil
	}
	own, err := s.ownSources()
	if err != nil {
		return false, err
	}
	all := map[string]int64{}
	maps.Copy(all, since)
	for id := range now {
		all[id] = since[id]
	}
	for id, revision := range all {
		if now[id] == revision {
			continue
		}
		ok, err := s.onlyBy(own, id, revision, func(r vault.Revision) string {
			if !follows(r) {
				return ""
			}
			return strings.TrimSpace(r.Text)
		})
		if errors.Is(err, vault.ErrNotFound) {
			return false, nil // Deleted for good, so nobody knows by whom.
		}
		if err != nil || !ok {
			return false, err
		}
	}
	return true, nil
}

// agreedNote is a page that a task writes to, at the version up to which nobody else
// changed the instructions in it.
type agreedNote struct {
	ID       string `json:"id"`
	Revision int64  `json:"revision"`
	// Words is a hash of the instructions, or empty without any.
	Words string `json:"words,omitempty"`
}

// noteOfTask is the page that a task writes to, if there is one.
func (s *Service) noteOfTask(t templates.Task) agreedNote {
	e, ok := tools.At(s.docs, t.Writes)
	if !ok || !t.IsPage() || e.Kind != vault.KindNote {
		return agreedNote{}
	}
	doc, err := s.docs.Read(e.ID)
	if err != nil {
		return agreedNote{}
	}
	return agreedNote{doc.ID, doc.Revision, wordsIn(doc.Text)}
}

func wordsIn(text string) string {
	words, _ := templates.Instructions(text)
	if words == "" {
		return ""
	}
	return hashOf(words)
}

// ownNote tells the same as ownNotes for the instructions in the page of a task. When that is
// another page by now, all of its versions count.
func (s *Service) ownNote(now, since agreedNote) (bool, error) {
	if now.ID == "" {
		return true, nil // The page is gone, and its instructions with it.
	}
	own, err := s.ownSources()
	if err != nil {
		return false, err
	}
	if now.ID != since.ID {
		since.Revision = 0
	}
	return s.onlyBy(own, now.ID, since.Revision, func(r vault.Revision) string { return wordsIn(r.Text) })
}

// ownSources tells which changes of what a task follows count as those of the owner.
func (s *Service) ownSources() (func(vault.Source) bool, error) {
	owner, err := s.personal(context.Background())
	return func(source vault.Source) bool {
		return source == vault.SourceBrowser || source == vault.SourceAssistant && !owner.AskFirst
	}, err
}

// onlyBy tells whether all changes of what counts in a note since a revision have one of
// these sources. Since 0, the note itself has to be from there too.
func (s *Service) onlyBy(from func(vault.Source) bool, id string, since int64, counts func(vault.Revision) string) (bool, error) {
	var after vault.Revision
	for before := int64(0); ; before = after.Revision {
		page, err := s.docs.History(id, before, 0)
		if err != nil {
			return false, err
		}
		if len(page) == 0 {
			return since == 0 && after.Revision == 1 && (from(after.Source) || counts(after) == ""), nil
		}
		for _, r := range page {
			if after.Revision > 0 && !from(after.Source) && counts(after) != counts(r) {
				return false, nil
			}
			if r.Revision <= since {
				return r.Revision == since, nil
			}
			after = r
		}
	}
}
