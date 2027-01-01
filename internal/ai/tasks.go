package ai

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"folio/internal/bell"
	"folio/internal/links"
	"folio/internal/mcpclient"
	"folio/internal/schedule"
	"folio/internal/templates"
	"folio/internal/tools"
	"folio/internal/vault"
	"folio/internal/wire"
)

// Scheduled tasks are the automations of the owner, which Folio runs by itself: the only
// runs that start without a message of the owner.
//
//   - tasks.go knows which tasks there are and what the owner agreed to
//   - task_run.go starts them at their time and keeps the results
//   - task_changes.go lets a run change its page or folder, and nothing else
//
// What a task does is in its note, which anybody who can write files can change.
// Whether it runs is only here. The owner agrees to the note as they see it, and
// what they change in the app later they agree to by doing it. After any other
// change the task waits until they agree again.

const taskSchema = `
CREATE TABLE IF NOT EXISTS ai_tasks (
 note TEXT PRIMARY KEY,
 agreement TEXT NOT NULL
);`

// agreement is what the server keeps of a task.
type agreement struct {
	On     bool      `json:"on"`
	Paused TaskPause `json:"paused,omitempty"` // only for failures
	// Terms are what the owner agreed to, and Revision the version of the note up
	// to which nobody else changed them.
	Terms    string `json:"terms"`
	Revision int64  `json:"revision"`
	// Projects are the project notes that the task follows, by ID, with the version up to
	// which nobody else changed them.
	Projects map[string]int64 `json:"projects,omitempty"`
	// Skills are the skill notes in Skills/ up to whose versions nobody else changed them.
	Skills map[string]int64 `json:"skills,omitempty"`
	// Note is the page that the task writes to, with the instructions in it.
	Note     agreedNote   `json:"note,omitzero"`
	Schedule string       `json:"schedule"`
	Allow    []ServerTool `json:"allow,omitempty"`
	// Handled is the time up to which nothing is left to run.
	Handled  time.Time `json:"handled"`
	Failures int       `json:"failures,omitzero"` // in a row
	// Running, Started and Saving are for a server that starts again and finds a
	// run that never ended: when it began, and whether it had got as far as
	// saving its changes. While Folio runs, taskBook knows what is running.
	Running bool        `json:"running,omitzero"`
	Started time.Time   `json:"started,omitzero"`
	Saving  bool        `json:"saving,omitzero"`
	Last    *TaskResult `json:"last,omitempty"`
}

// taskBook is what the service needs for tasks.
type taskBook struct {
	// Only task_changes.go may use it. The rest of the package reads the vault.
	apply func(vault.Operation) (vault.Receipt, error)
	now   func() time.Time

	mu      sync.Mutex // guards the table and what follows
	running map[string]context.CancelFunc
	changed bell.Bell
	wake    chan struct{}
}

func openTasks(store *vault.Store) (taskBook, error) {
	_, err := store.DB().Exec(taskSchema + madeSchema)
	return taskBook{
		apply: store.Apply, now: time.Now,
		running: map[string]context.CancelFunc{}, wake: make(chan struct{}, 1),
	}, err
}

var (
	errNoTask  = requestError{404, "There is no automation in this note any more."}
	errTasks   = requestError{500, "The automations can't be read."}
	errOther   = requestError{409, "The automation changed. Look at it again before you turn it on."}
	errOff     = requestError{409, "Turn the automation on first."}
	errRunning = requestError{409, "The automation is running already."}
)

// WatchTasks tells when the state of a task changed, until the returned function
// is called.
func (s *Service) WatchTasks() (<-chan struct{}, func()) { return s.tasks.changed.Watch() }

// load reads an agreement. Call it, save and forget with mu held.
func (s *Service) load(id string) (a agreement, err error) {
	var raw string
	err = s.db.QueryRow(`SELECT agreement FROM ai_tasks WHERE note=?`, id).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return a, nil
	}
	if err == nil {
		err = json.Unmarshal([]byte(raw), &a)
	}
	return a, err
}

func (s *Service) save(id string, a agreement) error {
	raw, err := json.Marshal(a)
	if err != nil {
		return err
	}
	if _, err := s.db.Exec(`INSERT INTO ai_tasks(note,agreement) VALUES (?,?) ON CONFLICT(note) DO UPDATE SET agreement=excluded.agreement`, id, string(raw)); err != nil {
		return err
	}
	s.tasks.changed.Ring()
	return nil
}

// agreements are those of all tasks that were ever turned on, by note.
func (s *Service) agreements() (map[string]agreement, error) {
	rows, err := s.db.Query(`SELECT note,agreement FROM ai_tasks`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	all := map[string]agreement{}
	for rows.Next() {
		var id, raw string
		var a agreement
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(raw), &a); err != nil {
			return nil, err
		}
		all[id] = a
	}
	return all, rows.Err()
}

// task reads the note of a task as it is now.
func (s *Service) task(id string) (templates.Task, vault.Document, error) {
	doc, err := s.docs.Read(id)
	if err != nil || doc.Kind != vault.KindNote || doc.Deleted {
		return templates.Task{}, doc, errNoTask
	}
	t, ok := templates.TaskIn(doc.Path, doc.Text)
	if !ok {
		return t, doc, errNoTask
	}
	t.ID = id
	return t, doc, nil
}

// plan is a task that can run as it is written.
type plan struct {
	templates.Task
	schedule schedule.Schedule
	target   target
	servers  []mcpclient.Server
}

// planFor reads a task. Its error tells the owner what is wrong with it.
func (s *Service) planFor(t templates.Task) (plan, error) {
	p := plan{Task: t}
	var err error
	if p.schedule, err = schedule.Parse(t.Schedule); err != nil {
		return p, err
	}
	if p.target, err = s.targetOf(t); err != nil {
		return p, err
	}
	if len(t.Blanks) > 0 {
		return p, fmt.Errorf("Fill in {{%s}} in the text. Nobody is there to ask when the automation runs.", t.Blanks[0])
	}
	if t.Text(s.docs, s.tasks.now()) == "" {
		return p, errors.New("Write below the properties what the assistant should do.")
	}
	if len(t.Servers) > maxServersInChat {
		return p, fmt.Errorf("An automation can use up to %d servers.", maxServersInChat)
	}
	servers := s.activeServers()
	for _, name := range t.Servers {
		at := slices.IndexFunc(servers, func(server mcpclient.Server) bool { return server.Name == name })
		if at < 0 {
			return p, fmt.Errorf("The MCP server %s is not set up.", name)
		}
		p.servers = append(p.servers, servers[at])
	}
	if s.Config().Model == "" {
		return p, errors.New("Choose a model in Settings → AI first.")
	}
	return p, nil
}

// targetOf finds the note or folder that a run may change.
func (s *Service) targetOf(t templates.Task) (target, error) {
	on := target{path: t.Writes, page: t.IsPage()}
	switch {
	case t.Writes == "":
		return on, errors.New("Say which note or folder the automation writes to.")
	case !vault.ValidPath(t.Writes):
		return on, fmt.Errorf("%s is not a path in this workspace.", t.Writes)
	case templates.HoldsAutomations(t.Writes):
		// Or a run could write what the next one runs.
		return on, errors.New("An automation can't write to automations.")
	case templates.HoldsSkills(t.Writes):
		// Or a run could write instructions that later runs or the assistant follow.
		return on, errors.New("An automation can't write to skills.")
	case templates.IsProject(t.Writes):
		return on, errors.New("An automation can't write to a project note, because the next run would follow what it says.")
	}
	if strings.Contains(t.Writes, "{{") {
		return on, errors.New("The note or folder can't have a {{blank}} in its name. Name a folder, and say in the text what its notes are called.")
	}
	if e, ok := tools.At(s.docs, t.Writes); ok {
		if (e.Kind == vault.KindNote) != on.page || e.Kind == vault.KindAsset {
			return on, fmt.Errorf("%s is neither a note nor a folder.", t.Writes)
		}
		on.path, on.entry = e.Path, e
		return on, nil
	}
	if e, ok := tools.At(s.docs, t.Writes+".md"); ok && !on.page && e.Kind == vault.KindNote {
		return on, fmt.Errorf("%s is a note. Write %s for it.", t.Writes, e.Path)
	}
	tree, _ := s.docs.Tree()
	for _, e := range tree {
		if !e.Deleted && strings.EqualFold(links.Form(e.Path), links.Form(t.Writes)) {
			return on, fmt.Errorf("Write %s, as its name is in the workspace.", e.Path)
		}
	}
	// The run makes it, and a model writes a name in this form.
	on.path = tools.Place(s.docs, links.Form(t.Writes))
	return on, nil
}

// agreed tells whether the owner agrees to a task as it is now, or else why it has to wait.
// It brings the agreement up to date with what they changed themselves.
func (s *Service) agreed(t templates.Task, doc vault.Document, a *agreement) (TaskPause, error) {
	terms, projects, skills := t.Terms(), s.projectsOf(t), s.skillsOf()
	same, sameSkills, note := maps.Equal(projects, a.Projects), maps.Equal(skills, a.Skills), s.noteOfTask(t)
	sameWords := note.Words == a.Note.Words
	if sameWords {
		a.Note = note // Saved with the next change of the agreement. The task itself writes there.
	}
	if terms == a.Terms && doc.Revision == a.Revision && same && sameSkills && sameWords {
		return "", nil
	}
	if terms != a.Terms {
		if own, err := s.ownerChanged(doc.ID, a.Revision); err != nil || !own {
			return TaskPauseChanged, err
		}
	}
	if !same {
		if own, err := s.ownProjects(t, projects, a.Projects); err != nil || !own {
			return TaskPauseProject, err
		}
	}
	if !sameSkills {
		if own, err := s.ownSkills(skills, a.Skills); err != nil || !own {
			return TaskPauseSkill, err
		}
	}
	if !sameWords {
		if own, err := s.ownNote(note, a.Note); err != nil || !own {
			return TaskPauseNote, err
		}
	}
	a.Terms, a.Revision, a.Projects, a.Skills, a.Note = terms, doc.Revision, projects, skills, note
	if t.Schedule != a.Schedule {
		// The new times count from when they were written, not those before.
		a.Schedule, a.Handled = t.Schedule, doc.EditedAt
	}
	return "", s.save(t.ID, *a)
}

// ownerChanged tells whether all changes of a task since a revision of its note
// were typed by the owner in the app.
func (s *Service) ownerChanged(id string, since int64) (bool, error) {
	typed := func(source vault.Source) bool { return source == vault.SourceBrowser }
	return s.onlyBy(typed, id, since, func(r vault.Revision) string {
		t, ok := templates.TaskIn(r.Path, r.Text)
		if !ok || r.Deleted {
			return ""
		}
		return t.Terms()
	})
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

// projectsOf are the project notes that a task follows, with their versions.
func (s *Service) projectsOf(t templates.Task) map[string]int64 {
	tree, _ := s.docs.Tree()
	found := map[string]int64{}
	for _, e := range templates.Projects(tree, t.Writes) {
		found[e.ID] = e.Revision
	}
	return found
}

// ownProjects tells whether the owner made all changes of the project notes of a task since
// some versions, also with the assistant unless it has to ask first. A run follows these
// notes like its own text.
func (s *Service) ownProjects(t templates.Task, now, since map[string]int64) (bool, error) {
	own, err := s.ownSources()
	if err != nil {
		return false, err
	}
	all := maps.Clone(since)
	if all == nil {
		all = map[string]int64{}
	}
	for id := range now {
		all[id] = since[id]
	}
	for id, revision := range all {
		if now[id] == revision {
			continue
		}
		ok, err := s.onlyBy(own, id, revision, func(r vault.Revision) string {
			if len(templates.Projects([]vault.Entry{r.Entry}, t.Writes)) == 0 {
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

// skillsOf are all live notes in Skills/ with their revisions.
func (s *Service) skillsOf() map[string]int64 {
	tree, _ := s.docs.Tree()
	found := map[string]int64{}
	for _, e := range tree {
		if e.Kind == vault.KindNote && !e.Deleted && templates.IsSkill(e.Path) {
			found[e.ID] = e.Revision
		}
	}
	return found
}

// ownSkills tells whether the owner made all changes to skill notes since some versions.
func (s *Service) ownSkills(now, since map[string]int64) (bool, error) {
	own, err := s.ownSources()
	if err != nil {
		return false, err
	}
	all := maps.Clone(since)
	if all == nil {
		all = map[string]int64{}
	}
	for id := range now {
		all[id] = since[id]
	}
	for id, revision := range all {
		if now[id] == revision {
			continue
		}
		ok, err := s.onlyBy(own, id, revision, func(r vault.Revision) string {
			if r.Deleted || !templates.IsSkill(r.Path) {
				return ""
			}
			return strings.TrimSpace(r.Text)
		})
		if errors.Is(err, vault.ErrNotFound) {
			return false, nil
		}
		if err != nil || !ok {
			return false, err
		}
	}
	return true, nil
}

// ownSources tells which changes of what a task follows count as those of the owner.
func (s *Service) ownSources() (func(vault.Source) bool, error) {
	owner, err := s.personal(context.Background())
	return func(source vault.Source) bool {
		return source == vault.SourceBrowser || source == vault.SourceAssistant && !owner.AskFirst
	}, err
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

// ownNote tells the same as ownProjects for the instructions in the page of a task. When
// that is another page by now, all of its versions count.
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

// describe is a task as the app shows it. Call it with mu held.
func (s *Service) describe(t templates.Task, doc vault.Document, a agreement) (Task, error) {
	p, problem := s.planFor(t)
	out := Task{
		ID: t.ID, Path: t.Path, Hash: doc.Hash, Schedule: t.Schedule, When: p.schedule.String(), Writes: t.Writes,
		New: p.target.path != "" && p.target.entry.ID == "", Servers: t.Servers, On: a.On, Allow: a.Allow, Last: a.Last,
	}
	_, out.Running = s.tasks.running[t.ID]
	if problem != nil {
		out.Problem = problem.Error()
	}
	if a.Terms == "" {
		return out, nil // The owner never turned it on.
	}
	pause, err := s.agreed(t, doc, &a)
	out.Known = pause == ""
	switch {
	case err != nil:
		return out, err
	case !a.On:
	case pause != "":
		out.Paused = pause
	case a.Paused != "":
		out.Paused = a.Paused
	case problem == nil:
		out.Next = p.next(a)
	}
	return out, nil
}

// next is when a task has to run. It is in the past for one that was missed.
func (p plan) next(a agreement) time.Time { return p.schedule.Next(a.Handled.In(time.Local)) }

func (s *Service) listTasks(w http.ResponseWriter, r *http.Request) {
	s.tasks.mu.Lock()
	defer s.tasks.mu.Unlock()
	now := s.tasks.now()
	list := TaskList{Tasks: []Task{}, Now: now, Zone: time.Local.String()}
	if list.Zone == "Local" {
		list.Zone, _ = now.Zone()
	}
	owner, err := s.personal(r.Context())
	if err == nil {
		list.AskFirst, err = owner.AskFirst, s.turnOnMade()
	}
	if err != nil {
		refuse(w, errTasks)
		return
	}
	for _, found := range templates.Tasks(s.docs) {
		// Read again, for the state of the note that belongs to its text.
		t, doc, err := s.task(found.ID)
		if err != nil {
			continue
		}
		a, err := s.load(t.ID)
		if err == nil {
			var task Task
			task, err = s.describe(t, doc, a)
			list.Tasks = append(list.Tasks, task)
		}
		if err != nil {
			refuse(w, errTasks)
			return
		}
	}
	wire.Write(w, 200, list)
}

// answerTask sends a task as it is after a change.
func (s *Service) answerTask(w http.ResponseWriter, id string) {
	t, doc, err := s.task(id)
	if err != nil {
		refuse(w, err)
		return
	}
	a, err := s.load(id)
	if err != nil {
		refuse(w, errTasks)
		return
	}
	task, err := s.describe(t, doc, a)
	if err != nil {
		refuse(w, errTasks)
		return
	}
	wire.Write(w, 200, task)
}

// switchTask turns a task on or off. This is the only way to turn one on, apart
// from one that the assistant made for the owner: task_made.go.
func (s *Service) switchTask(w http.ResponseWriter, r *http.Request) {
	var q TaskSwitch
	if !wire.Read(w, r, &q, 64<<10) {
		return
	}
	id := r.PathValue("id")
	s.tasks.mu.Lock()
	defer s.tasks.mu.Unlock()
	a, err := s.load(id)
	if err != nil {
		refuse(w, errTasks)
		return
	}
	if q.On {
		err = s.agree(id, q, &a)
	} else {
		a.On, a.Paused, a.Failures = false, "", 0
		if stop := s.tasks.running[id]; stop != nil {
			stop()
		}
		// What an answer changed in it can still be on its way here. It must not turn it on again.
		if e, ok := s.docs.Lookup(id); ok {
			if _, err := s.db.Exec(`DELETE FROM ai_tasks_made WHERE path=?`, e.Path); err != nil {
				refuse(w, errTasks)
				return
			}
		}
	}
	if err != nil {
		refuse(w, err)
		return
	}
	if err := s.save(id, a); err != nil {
		refuse(w, errTasks)
		return
	}
	s.answerTask(w, id)
}

// agree notes what the owner agrees to: the note as they see it, and the tools
// that they chose.
func (s *Service) agree(id string, q TaskSwitch, a *agreement) error {
	t, doc, err := s.task(id)
	if err != nil {
		return err
	}
	if doc.Hash != q.Hash {
		return errOther
	}
	if _, err := s.planFor(t); err != nil {
		return requestError{400, err.Error()}
	}
	a.Allow = nil
	for _, tool := range q.Allow {
		if !slices.Contains(t.Servers, tool.Server) || tool.Tool == "" || len(a.Allow) >= maxAllowed {
			return errRequest
		}
		a.Allow = append(a.Allow, ServerTool{Server: tool.Server, Tool: tool.Tool})
	}
	a.On, a.Paused, a.Failures = true, "", 0
	a.Terms, a.Revision, a.Projects, a.Skills, a.Note = t.Terms(), doc.Revision, s.projectsOf(t), s.skillsOf(), s.noteOfTask(t)
	a.Schedule, a.Handled = t.Schedule, s.tasks.now()
	return nil
}

const (
	maxAllowed       = 64
	descriptionBytes = 240
)

// taskTools are the tools that a run can use only if the owner allows them.
func (s *Service) taskTools(w http.ResponseWriter, r *http.Request) {
	t, _, err := s.task(r.PathValue("id"))
	if err != nil {
		refuse(w, err)
		return
	}
	p, err := s.planFor(t)
	if err != nil {
		refuse(w, requestError{400, err.Error()})
		return
	}
	ctx, done, err := s.begin(r)
	if err != nil {
		refuse(w, err)
		return
	}
	defer done()
	session := mcpclient.Open(ctx, p.servers)
	defer session.Close()
	out := TaskTools{Tools: []ServerTool{}, Problems: session.Problems}
	for _, tool := range session.Tools {
		if tool.Asks {
			about := visible(strings.Join(strings.Fields(tool.About), " "))
			out.Tools = append(out.Tools, ServerTool{Server: tool.Server, Tool: tool.Own, Description: shorten(about, descriptionBytes)})
		}
	}
	wire.Write(w, 200, out)
}

// runNow starts a task that is on before its time.
func (s *Service) runNow(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.tasks.mu.Lock()
	defer s.tasks.mu.Unlock()
	t, doc, err := s.task(id)
	if err != nil {
		refuse(w, err)
		return
	}
	if err := s.startTask(t, doc, false); err != nil {
		refuse(w, err)
		return
	}
	s.answerTask(w, id)
}
