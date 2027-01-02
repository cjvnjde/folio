package ai

import (
	"context"
	"crypto/rand"
	"errors"
	"log"
	"path"
	"slices"
	"strings"
	"time"

	"folio/internal/mcpclient"
	"folio/internal/templates"
	"folio/internal/tools"
	"folio/internal/vault"
)

const (
	// How many tasks run by themselves at once. The rest of what the provider may
	// do at the same time is for the owner.
	maxTasks = 2
	// After so many failures in a row a task waits for the owner.
	maxFailures = 3
	// Nobody looks after a task, and the next run comes anyway.
	taskLimit = 2 * time.Hour
	// A note can have no schedule for so long, while the owner edits it, and still
	// be the task that they turned on.
	maxUnscheduled = 10 * time.Minute
	// The list of tasks keeps this much of an answer.
	resultTextBytes = 2 << 10
)

// StartTasks runs the tasks that are due, until ctx ends. Close waits for it.
func (s *Service) StartTasks(ctx context.Context) error {
	if err := s.clearInterrupted(); err != nil {
		return err
	}
	s.workers.Go(func() {
		for ctx.Err() == nil {
			if err := s.runDue(); err != nil {
				log.Printf("scheduled tasks: %v", err)
			}
			now := s.tasks.now()
			// At the start of each minute, also after the computer was asleep.
			minute := time.NewTimer(now.Truncate(time.Minute).Add(time.Minute).Sub(now))
			select {
			case <-ctx.Done():
			case <-minute.C:
			case <-s.tasks.wake:
			}
			minute.Stop()
		}
	})
	return nil
}

// clearInterrupted closes the runs that ended together with the server. Nobody
// knows what they did on other servers, so they don't start again by themselves.
func (s *Service) clearInterrupted() error {
	s.tasks.mu.Lock()
	defer s.tasks.mu.Unlock()
	all, err := s.agreements()
	if err != nil {
		return err
	}
	for id, a := range all {
		if !a.Running {
			continue
		}
		last := TaskResult{At: a.Started, Failed: true, Text: stoppedByServer + left(a.Saving)}
		if last.At.IsZero() {
			last.At = a.Handled // An older Folio noted the run.
		}
		a.Last = &last
		a.Running, a.Started, a.Saving = false, time.Time{}, false
		if err := s.save(id, a); err != nil {
			return err
		}
	}
	return nil
}

const stoppedByServer = "Folio stopped during this run. "

// left says what a run that never came to its end left in the notes. A run
// saves its changes one after the other at its end, and nothing before.
func left(saving bool) string {
	if saving {
		return "Some of its changes can be in your notes. See their version history."
	}
	return "Nothing was changed in your notes."
}

// markSaving notes that a run begins to save its changes. It is noted before the
// first one, or a server that starts again would say that nothing was changed.
func (s *Service) markSaving(id string) error {
	s.tasks.mu.Lock()
	defer s.tasks.mu.Unlock()
	a, err := s.load(id)
	if err == nil {
		a.Saving = true
		err = s.save(id, a)
	}
	if err != nil {
		log.Printf("scheduled task: %v", err)
		return errTasks
	}
	return nil
}

// runDue starts the tasks whose time has come. One that was missed several times,
// because the server was off, runs once.
func (s *Service) runDue() (err error) {
	// The tasks come again in a minute.
	defer survive("scheduled tasks", func() { err = errTasks })
	if !s.Config().Configured {
		return nil
	}
	s.tasks.mu.Lock()
	defer s.tasks.mu.Unlock()
	if err := s.turnOnMade(); err != nil {
		return err
	}
	all, err := s.agreements()
	if err != nil {
		return err
	}
	type due struct {
		t   templates.Task
		doc vault.Document
		at  time.Time
	}
	var list []due
	now := s.tasks.now()
	for id, a := range all {
		t, doc, unknown := s.task(id)
		if e, ok := s.docs.Lookup(id); !ok || e.Deleted || unknown != nil && now.Sub(e.EditedAt) > maxUnscheduled {
			// What comes back from the trash, or gets a schedule again, has to be
			// turned on again.
			if _, err := s.db.Exec(`DELETE FROM ai_tasks WHERE note=?`, id); err != nil {
				return err
			}
			if stop := s.tasks.running[id]; stop != nil {
				stop() // Nobody agrees to what it would write.
			}
			continue
		}
		// Whether it runs is not in the table: a run whose end could not be saved
		// would keep its task from ever running again.
		if unknown != nil || !a.On || a.Paused != "" || s.tasks.running[id] != nil {
			continue
		}
		p, err := s.planFor(t)
		if err != nil {
			continue // The app says what is wrong.
		}
		if pause, err := s.agreed(t, doc, &a); err != nil {
			return err
		} else if pause != "" {
			continue
		}
		if a.Handled.After(now) {
			// The clock was wrong when it ran last.
			a.Handled = now
			if err := s.save(id, a); err != nil {
				return err
			}
		}
		if at := p.next(a); !at.After(now) {
			list = append(list, due{t, doc, at})
		}
	}
	slices.SortFunc(list, func(a, b due) int { return a.at.Compare(b.at) })
	for _, d := range list {
		if len(s.tasks.running) >= maxTasks {
			break // The next one starts when one of them ends.
		}
		if err := s.startTask(d.t, d.doc, true); err != nil {
			break // The provider is busy with what the owner asks.
		}
	}
	return nil
}

// startTask runs a task in the background, if the owner turned it on and agrees
// to it as it is. Every run comes through here. Call it with mu held.
func (s *Service) startTask(t templates.Task, doc vault.Document, planned bool) error {
	a, err := s.load(t.ID)
	if err != nil {
		return errTasks
	}
	if !a.On || a.Paused != "" {
		return errOff
	}
	if pause, err := s.agreed(t, doc, &a); err != nil {
		return errTasks
	} else if pause != "" {
		return errOther
	}
	p, err := s.planFor(t)
	if err != nil {
		return requestError{400, err.Error()}
	}
	if s.tasks.running[t.ID] != nil {
		return errRunning
	}
	s.mu.Lock()
	if err := s.capacity(); err != nil {
		s.mu.Unlock()
		return err
	}
	ctx, stop := context.WithTimeout(context.Background(), taskLimit)
	r := &run{cancel: func(error) { stop() }}
	s.active[r] = struct{}{}
	s.workers.Add(1)
	s.mu.Unlock()

	before, now := a.Handled, s.tasks.now()
	a.Running, a.Started, a.Saving = true, now, false
	if planned {
		a.Handled = now
	}
	s.tasks.running[t.ID] = stop
	if err := s.save(t.ID, a); err != nil {
		log.Printf("scheduled task: %v", err)
		s.endTask(t.ID, r)
		return errTasks
	}
	go func() {
		result, again := s.runTask(ctx, p, a.Allow, now)
		s.tasks.mu.Lock()
		defer s.tasks.mu.Unlock()
		defer func() {
			s.endTask(t.ID, r)
			// There is room for the next one.
			select {
			case s.tasks.wake <- struct{}{}:
			default:
			}
		}()
		// The owner can have turned it off meanwhile.
		a, err := s.load(t.ID)
		if err != nil {
			log.Printf("scheduled task: %v", err)
			return
		}
		a.Running, a.Started, a.Saving = false, time.Time{}, false
		switch {
		case again && planned:
			// It did nothing yet, so it can start again together with the server.
			a.Handled = before
		case again:
			// Its time has not come, so nothing starts it again.
			a.Last = &TaskResult{At: result.At, Failed: true, Text: stoppedByServer + left(false)}
		case !result.Failed:
			a.Last, a.Failures = &result, 0
		default:
			a.Last = &result
			if a.On {
				a.Failures++
			}
			if a.Failures >= maxFailures {
				a.Paused = TaskPauseFailed
			}
		}
		if err := s.save(t.ID, a); err != nil {
			log.Printf("scheduled task: %v", err)
		}
	}()
	return nil
}

// endTask forgets a run. It doesn't look for what is due: a run that could not even
// start would be due again at once, for as long as the disk is full.
func (s *Service) endTask(id string, r *run) {
	r.cancel(nil)
	delete(s.tasks.running, id)
	s.mu.Lock()
	delete(s.active, r)
	s.mu.Unlock()
	s.workers.Done()
}

// runTask asks the model and saves what it changed. Again tells that the server
// stops, and that the run left no trace.
func (s *Service) runTask(ctx context.Context, p plan, allow []ServerTool, now time.Time) (result TaskResult, again bool) {
	result = TaskResult{At: now.UTC()}
	var w *work
	saving := false
	defer survive("scheduled task", func() {
		result.Failed, result.Text, again = true, "Folio made a mistake during this run. "+left(saving), false
		if w != nil {
			result.Calls = w.calls
			result.Text += w.outcomeOfCalls()
		}
	})
	w, err := s.prepareTask(p, allow, now)
	if err != nil {
		result.Failed, result.Text = true, err.Error()
		return result, false
	}
	s.routeBeforeTurn(ctx, w)
	final, err := s.generate(ctx, w, func(RunEvent) {})
	result.Calls = w.calls
	if ctx.Err() != nil {
		result.Failed = true
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			result.Text = "The run took too long." + w.outcomeOfCalls()
			return result, false
		}
		result.Text = "Stopped." + w.outcomeOfCalls()
		s.mu.Lock()
		defer s.mu.Unlock()
		return result, s.closed && !w.changedElsewhere()
	}
	if err == nil {
		saving = true
		result.Pages, err = s.keep(w, p.ID, now)
	}
	if err != nil {
		result.Failed, result.Text = true, err.Error()+w.outcomeOfCalls()
		return result, false
	}
	result.Text = shorten(strings.TrimSpace(final.Reply), resultTextBytes)
	return result, false
}

// changedElsewhere tells whether a server can have done something for the run that
// must not be done twice.
func (w *work) changedElsewhere() bool {
	return slices.ContainsFunc(w.calls, func(call ServerCall) bool {
		if call.Status == CallStatusDeclined {
			return false
		}
		at := slices.IndexFunc(w.session.Tools, func(t mcpclient.Tool) bool { return t.Server == call.Server && t.Own == call.Tool })
		return at < 0 || w.session.Tools[at].Asks
	})
}

// place is what a scheduled run can change, as the model sees it.
type place struct {
	Path string `json:"path"`
	Kind string `json:"kind"` // page or folder
	New  bool   `json:"new,omitzero"`
}

// prepareTask makes a run of an automation. It has no open page, no chat and
// nobody who answers, and the same limits as a message of the owner.
func (s *Service) prepareTask(p plan, allow []ServerTool, now time.Time) (*work, error) {
	q := RunRequest{ID: "task-" + rand.Text(), Prompt: p.Text(s.docs, now), Servers: p.Servers, DocumentID: p.target.entry.ID}
	if err := chooseModel(&q, s.Config()); err != nil {
		return nil, err
	}
	page := ""
	home := ""
	if p.target.page {
		if p.target.entry.ID != "" {
			page = p.target.entry.ID
		} else if dir := path.Dir(p.target.path); dir != "." {
			home = dir
		}
	} else {
		home = p.target.path
	}
	w := s.newWork(q, now)
	w.target, w.page, w.folder = &p.target, page, vault.Entry{Path: home}
	w.in = input{
		Instruction: q.Prompt, Now: now.Format("Monday, " + time.RFC3339),
		Target: &place{Path: p.target.path, Kind: "folder", New: p.target.entry.ID == ""},
	}
	w.permit = func(_ context.Context, call ServerQuestion) (bool, error) {
		return slices.Contains(allow, ServerTool{Server: call.Server, Tool: call.Tool}), nil
	}
	if p.target.page {
		w.in.Target.Kind = "page"
		if p.target.entry.ID != "" {
			doc, err := w.Read(p.target.entry.ID)
			if err != nil {
				return nil, errVault
			}
			w.scope = doc.Text
			if err := w.showTarget(); err != nil {
				return nil, err
			}
		}
	}
	if err := w.showRules(); err != nil {
		return nil, err
	}
	w.showSkills()
	if err := s.remind(w); err != nil {
		return nil, err
	}
	if w.mentioned = p.servers; w.owner.AskFirst {
		s.introduce(w, p.servers)
	} else {
		s.introduce(w, s.activeServers())
	}
	w.recall()
	return w, nil
}

// inTask are the tools with which a scheduled run can change something.
var inTask = []string{"create_note", "create_folder", "patch_note", "write_note", "attach_file", "edit_sheet"}

// taskTool tells whether a scheduled run has a tool. It has no browser to look at
// a canvas with, and nobody who looks at its pictures.
func taskTool(t tools.Tool) bool {
	return (!t.Changes || slices.Contains(inTask, t.Name)) && t.Name != "read_canvas" && t.Name != makePicture.Name && t.Name != runPython.Name
}
