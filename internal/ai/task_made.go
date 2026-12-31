package ai

import (
	"slices"
	"time"

	"folio/internal/templates"
)

// An owner who doesn't want to be asked first doesn't have to turn on a task that
// the assistant made for them in a chat. The note of the task comes only when the
// changes of the answer are made, by the browser or by the server. So until then
// Folio keeps the terms, and only a note with exactly these is turned on.

const madeSchema = `
CREATE TABLE IF NOT EXISTS ai_tasks_made (
 path TEXT PRIMARY KEY,
 terms TEXT NOT NULL,
 at INTEGER NOT NULL
);`

// How long the changes of an answer can take.
const madeFor = 24 * time.Hour

// made notes the tasks that a run wrote for the owner. One that was there before
// stays on, off or paused.
func (s *Service) made(w *work) error {
	if w.owner.AskFirst || !w.inChat() {
		return nil
	}
	s.tasks.mu.Lock()
	defer s.tasks.mu.Unlock()
	for _, d := range w.tasksWritten() {
		path := w.entries[d.ID].Path
		if d.Revision > 0 && !s.stillAgreed(d.ID) {
			continue
		}
		t, _ := templates.TaskIn(path, d.Text)
		if _, err := s.db.Exec(`INSERT OR REPLACE INTO ai_tasks_made(path,terms,at) VALUES (?,?,?)`, path, t.Terms(), s.tasks.now().UnixMilli()); err != nil {
			return err
		}
	}
	return nil
}

// stillAgreed tells whether a task is on and the owner agrees to it as it was before the
// run. Otherwise what an agent wrote into it would start along with the change of the
// assistant, and the owner never saw it. Call it with mu of the tasks held.
func (s *Service) stillAgreed(id string) bool {
	a, err := s.load(id)
	if err != nil || !a.On || a.Paused != "" {
		return false
	}
	doc, err := s.docs.Read(id)
	if err != nil {
		return false
	}
	t, ok := templates.TaskIn(doc.Path, doc.Text)
	if ok {
		if own, err := s.ownProjects(t, s.projectsOf(t), a.Projects); err != nil || !own {
			return false
		}
		if own, err := s.ownSkills(s.skillsOf(), a.Skills); err != nil || !own {
			return false
		}
		if note := s.noteOfTask(t); note.Words != a.Note.Words {
			if own, err := s.ownNote(note, a.Note); err != nil || !own {
				return false
			}
		}
	}
	if ok && t.Terms() == a.Terms {
		return true
	}
	own, err := s.ownerChanged(id, a.Revision)
	return err == nil && own
}

// turnOnMade turns these tasks on, once their notes are there. Call it with mu of
// the tasks held, before the state of a task counts.
func (s *Service) turnOnMade() error {
	rows, err := s.db.Query(`SELECT path,terms,at FROM ai_tasks_made`)
	if err != nil {
		return err
	}
	defer rows.Close()
	type task struct {
		path, terms string
		at          int64
	}
	var list []task
	for rows.Next() {
		var one task
		if err := rows.Scan(&one.path, &one.terms, &one.at); err != nil {
			return err
		}
		list = append(list, one)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, one := range list {
		if !s.turnOn(one.path, one.terms) && s.tasks.now().Sub(time.UnixMilli(one.at)) < madeFor {
			continue
		}
		if _, err := s.db.Exec(`DELETE FROM ai_tasks_made WHERE path=?`, one.path); err != nil {
			return err
		}
	}
	return nil
}

// turnOn tells whether there is nothing more to do for a task that was made.
func (s *Service) turnOn(path, terms string) bool {
	e, ok := s.at(path)
	if !ok {
		return false
	}
	t, doc, err := s.task(e.ID)
	if err != nil || t.Terms() != terms {
		return false
	}
	a, err := s.load(e.ID)
	if err != nil {
		return false
	}
	allow := slices.DeleteFunc(a.Allow, func(tool ServerTool) bool { return !slices.Contains(t.Servers, tool.Server) })
	if s.agree(e.ID, TaskSwitch{On: true, Hash: doc.Hash, Allow: allow}, &a) != nil {
		return true // Its note says what is wrong. Then the owner turns it on.
	}
	return s.save(e.ID, a) == nil
}
