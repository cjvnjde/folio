package ai

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"

	"folio/internal/merge"
	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
	"folio/internal/wire"
)

// What a run changed is saved in one of two ways:
//
//   - A browser that shows the note takes the changes and makes them in the
//     editor, where the owner sees them at once and can undo them.
//   - When no browser takes them, because the note or the app was closed, they
//     are saved here. This file and task_changes.go are the only ones that write
//     to the vault for an AI.
//
// Only a new picture is saved while the run still works: pictures.go.
//
// Until then they are in a table, so nothing is lost when the server stops. Those that a browser
// has taken stay there as well, until it says what became of them: its page can be closed before it
// has made them. The next one gives them back.
const unsavedSchema = `
CREATE TABLE IF NOT EXISTS ai_unsaved (
 request_id TEXT PRIMARY KEY,
 changes TEXT NOT NULL,
 taken TEXT NOT NULL DEFAULT '',
 taken_at INTEGER NOT NULL DEFAULT 0
);`

// openUnsaved upgrades the table of an earlier version. With a time in taken_at, a browser can have
// made some of the changes.
func openUnsaved(db *sql.DB) error {
	_, err := ensureColumn(db, "ai_unsaved", "taken_at", `INTEGER NOT NULL DEFAULT 0`)
	return err
}

// A browser that comes back later than this finds its changes gone. The owner has long gone on
// without them.
const keptTaken = 7 * 24 * time.Hour

// byServer stands in place of the name of a browser once the server has begun to save the
// changes. It can stop halfway, and then only the server knows which are made.
const byServer = "server"

// change is one thing to save. What only the server can know, such as the
// current revision, is added when its turn comes.
type change struct {
	Kind ChangeKind      `json:"kind"`
	Op   vault.Operation `json:"op"`
	// Seen is the file as the run saw it, or absent for one that the run made.
	Seen *vault.Entry `json:"seen,omitempty"`
	// Path is where the file is when its turn comes.
	Path string `json:"path"`
	// Data is the new content of an attachment, or the picture of an icon. A copy
	// without it has that of From.
	Data []byte       `json:"data,omitempty"`
	From *vault.Entry `json:"from,omitempty"`
	// Revision is the older version of an attachment that a copy or the changes of a
	// canvas start from.
	Revision int64 `json:"revision,omitzero"`
	// Anchored tells that a discussion is new or on another passage. Its place is
	// then one in BaseText.
	Anchored bool `json:"anchored,omitzero"`
	// Folds are the sections to collapse or open. That is no operation of the vault.
	Folds []vault.Fold `json:"folds,omitempty"`
	// Sizes are the chosen block sizes of a note. That is no operation of the vault.
	Sizes []vault.KeptSize `json:"sizes,omitempty"`
	// Spelling turns spell check on or off for a note (when Op.EntityID is set) or globally.
	Spelling *bool `json:"spelling,omitempty"`
	// At is when the run began. What the owner wrote after that is newer than its edits.
	At time.Time `json:"at,omitzero"`
}

// The last change of a reply to a comment: what the assistant says there. Its
// text can depend on what became of the changes before.
const changeKindReply ChangeKind = "reply"

// unsaved is everything that a run leaves to be saved.
type unsaved struct {
	Changes []change `json:"changes"`
	// Drawing tells that there are marks for a picture, which only a browser draws.
	Drawing bool `json:"drawing,omitzero"`
}

func (u unsaved) empty() bool { return len(u.Changes) == 0 && !u.Drawing }

// unsavedOf lists what a run changed, in the order in which it has to be saved.
func (w *work) unsavedOf(started time.Time, final RunEvent) unsaved {
	edits, steps := w.todo()
	u := unsaved{Drawing: w.drawing != nil}
	if len(edits) > 0 {
		d := w.drafts[w.noteID()]
		seen := d.Entry
		seen.Revision = w.BaseRevision
		u.Changes = append(u.Changes, change{
			Kind: ChangeKindEdit, Path: d.Path, Seen: &seen,
			Op: vault.Operation{Kind: vault.OpKindEdit, EntityID: d.ID, BaseRevision: w.BaseRevision, Text: d.Text, BaseText: &d.saved},
		})
		if w.ThreadID != "" {
			if t, ok := w.followed(d); ok {
				u.Changes = append(u.Changes, change{
					Kind: ChangeKindThread, Path: d.Path, Seen: &seen, Anchored: true,
					Op: vault.Operation{Kind: vault.OpKindThread, EntityID: d.ID, Thread: &t, BaseText: &d.Text},
				})
			}
		}
	}
	for _, s := range steps {
		if s.Kind == ChangeKindEditFile && s.Entry == nil {
			continue // A new copy is saved with its changes.
		}
		u.Changes = append(u.Changes, w.changeOf(s))
	}
	if pageSizes := w.computeSizes(w.page); len(pageSizes) > 0 {
		if d := w.drafts[w.page]; d != nil {
			seen := d.Entry
			u.Changes = append(u.Changes, change{
				Kind: ChangeKindResize, Path: d.Path, Seen: &seen,
				Op: vault.Operation{EntityID: d.ID}, Sizes: pageSizes,
			})
		}
	}
	if w.ThreadID != "" {
		said := vault.Message{ID: w.ID + "-ai", Author: "ai", Text: final.Reply, At: time.Now().UTC()}
		u.Changes = append(u.Changes, change{Kind: changeKindReply, Op: vault.Operation{
			Kind: vault.OpKindThread, EntityID: w.DocumentID, Thread: &vault.Thread{ID: w.ThreadID, Messages: []vault.Message{said}},
		}})
	}
	for i := range u.Changes {
		u.Changes[i].At = started.UTC()
	}
	return u
}

// followed is the discussion that the run answers in, on the text that took the
// place of its passage.
func (w *work) followed(d *draft) (vault.Thread, bool) {
	at := slices.IndexFunc(d.Threads, func(t vault.Thread) bool { return t.ID == w.ThreadID })
	if at < 0 || len(w.spans) != 1 {
		return vault.Thread{}, false
	}
	t, now := d.Threads[at], d.now(w.spans[0])
	if d.crossed(w.spans[0]) && t.Status != vault.ThreadStatusDetached {
		return vault.Thread{}, false // Its words are still there, and saving the edit follows them.
	}
	if strings.TrimSpace(d.Text[now.From:now.To]) == "" {
		return vault.Thread{}, false // Nothing is left to talk about.
	}
	t.Quote, t.Visible, t.Status = d.Text[now.From:now.To], d.Text[now.From:now.To], vault.ThreadStatusOpen
	t.From = offset.UTF16(d.Text[:now.From])
	t.To = t.From + offset.UTF16(t.Quote)
	t.Prefix, t.Suffix = tools.Nearby(d.Text[:now.From], d.Text[now.To:])
	return t, true
}

func (w *work) changeOf(s step) change {
	c := change{Kind: s.Kind, Path: s.Path, Seen: s.Entry, Anchored: s.Anchored, Op: vault.Operation{EntityID: s.id}}
	d := w.drafts[s.id]
	switch s.Kind {
	case ChangeKindEdit:
		c.Op.Kind, c.Op.BaseRevision, c.Op.Text, c.Op.BaseText = vault.OpKindEdit, d.Revision, d.Text, &d.saved
	case ChangeKindCreateNote:
		c.Op.Kind, c.Op.FileKind, c.Op.Text = vault.OpKindCreate, vault.KindNote, d.Text
	case ChangeKindCreateFolder:
		c.Op.Kind, c.Op.FileKind = vault.OpKindCreate, vault.KindFolder
	case ChangeKindMove:
		c.Op.Kind, c.Op.Path = vault.OpKindMove, s.To
	case ChangeKindIcon:
		c.Op.Kind, c.Data = vault.OpKindMove, s.Picture
	case ChangeKindTrash:
		c.Op.Kind = vault.OpKindTrash
	case ChangeKindRestore:
		c.Op.Kind, c.Op.RestoreRevision = vault.OpKindRestore, s.Revision
	case ChangeKindCreateFile:
		c.Op.Kind, c.Data = vault.OpKindAsset, []byte(d.Text)
	case ChangeKindEditFile:
		c.Op.Kind, c.Op.BaseRevision, c.Data = vault.OpKindAsset, d.Revision, []byte(d.Text)
	case ChangeKindCopy:
		c.Op.Kind, c.From, c.Seen, c.Revision = vault.OpKindAsset, s.Entry, nil, s.Revision
		// The run can have changed the original before it made the copy.
		if d != nil && d.Text != d.saved {
			c.Data = []byte(d.Text)
		}
	case ChangeKindCreateCanvas, ChangeKindEditCanvas:
		c.Op.Kind, c.Data, c.Revision = vault.OpKindAsset, []byte(w.canvas(s.id).file), s.Revision
		if s.Kind == ChangeKindCreateCanvas {
			c.From, c.Seen = s.Entry, nil
		} else if s.Entry != nil {
			c.Op.BaseRevision = w.canvas(s.id).entry.Revision
		}
	case ChangeKindThread, ChangeKindDeleteThread:
		c.Op.Kind, c.Op.Thread, c.Op.DeleteThread = vault.OpKindThread, s.Thread, s.Kind == ChangeKindDeleteThread
		if s.Anchored {
			c.Op.BaseText = &d.Text
		}
	case ChangeKindFold:
		c.Folds = s.Folds
	case ChangeKindResize:
		c.Sizes = s.Sizes
	case ChangeKindSpelling:
		c.Spelling = s.Spelling
	}
	return c
}

// settle has the changes of a run saved when it is over. The browsers that
// follow it get a moment to take them. It returns what went wrong, which the owner
// should see before the next message goes out.
func (s *Service) settle(r *run, id string, followed bool) string {
	if followed {
		select {
		case <-r.settled:
			return ""
		case <-s.closing:
			return "" // They are saved when the server starts again.
		case <-time.After(s.takeTimeout):
		}
	}
	problem := s.saveRun(id)
	s.close(r)
	return problem
}

// saveRun saves the changes of a run, and returns what went wrong for the owner to read.
func (s *Service) saveRun(id string) string {
	saved, err := s.saveChanges(id)
	if err != nil {
		log.Printf("ai run: %v", err)
		return "The changes could not be saved."
	}
	if saved.Error == "" {
		return ""
	}
	return strings.TrimSpace(unmade[saved.Outcome] + " " + saved.Error)
}

// close tells those who wait for it that the changes of a run are taken or saved.
func (s *Service) close(r *run) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// Somebody can ask too early, when there are no changes yet.
	if r != nil && r.done && !r.isSettled {
		r.isSettled = true
		close(r.settled)
	}
}

// saveLeft saves what was left when the server stopped.
func (s *Service) saveLeft() error {
	// A browser took the others and has not said what became of them. It can have saved
	// them, so only that browser can give them back.
	if _, err := s.db.Exec(`DELETE FROM ai_unsaved WHERE taken NOT IN ('',?) AND taken_at<?`, byServer, time.Now().Add(-keptTaken).UnixMilli()); err != nil {
		return err
	}
	rows, err := s.db.Query(`SELECT request_id FROM ai_unsaved WHERE taken IN ('',?)`, byServer)
	if err != nil {
		return err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, id := range ids {
		// Whatever is wrong with them must not keep Folio from starting.
		problem := s.saveRun(id)
		if problem == "" {
			continue
		}
		log.Printf("ai run %s: %s", id, problem)
		s.takeNext(nil, id) // The owner looks at it first.
		var q RunRequest
		// A comment has it in its answer.
		if s.db.QueryRow(`SELECT document_id,conversation_id,prompt FROM ai_turns WHERE request_id=? AND conversation_id<>''`, id).Scan(&q.DocumentID, &q.ConversationID, &q.Prompt) == nil {
			s.tellLeft(q, problem)
		}
	}
	return nil
}

// claim lets a browser take the changes of a finished run, or has them saved here.
func (s *Service) claim(w http.ResponseWriter, req *http.Request) {
	var q ChangesClaim
	if !wire.Read(w, req, &q, 512) {
		return
	}
	id := req.PathValue("id")
	s.mu.Lock()
	r := s.runs[id]
	s.mu.Unlock()
	if r != nil && q.Watching {
		// Another browser may be about to take them.
		select {
		case <-r.settled:
		case <-req.Context().Done():
			return
		case <-time.After(s.takeTimeout + time.Second):
		}
	}
	var saved ChangesSaved
	var err error
	switch {
	case q.Back:
		if err = s.giveBack(req.Context(), id, q.By, q.Begun); err == nil {
			saved, err = s.saveChanges(id)
			defer s.talked.Ring() // The chat says now what became of them.
		}
	case q.By != "":
		saved, err = s.take(req.Context(), id, q.By)
	case q.Watching:
		saved, err = s.savedOf(id)
	default:
		saved, err = s.saveChanges(id)
	}
	if err != nil {
		refuse(w, errHistory)
		return
	}
	if !q.Watching {
		s.close(r)
	}
	wire.Write(w, 200, saved)
}

// take gives the changes to a browser. It can ask again when the answer got lost.
func (s *Service) take(ctx context.Context, id, by string) (ChangesSaved, error) {
	s.keeping.Lock()
	defer s.keeping.Unlock()
	res, err := s.db.ExecContext(ctx, `UPDATE ai_unsaved SET taken=?1, taken_at=?3 WHERE request_id=?2 AND taken IN ('',?1)`, by, id, time.Now().UnixMilli())
	if err != nil {
		return ChangesSaved{}, err
	}
	if n, err := res.RowsAffected(); err != nil || n == 1 {
		return ChangesSaved{Taken: n == 1}, err
	}
	return s.savedOf(id)
}

// giveBack takes the changes of a run back from a browser, so that they can be saved here. They
// stay with any other one.
func (s *Service) giveBack(ctx context.Context, id, by string, begun bool) error {
	s.keeping.Lock()
	defer s.keeping.Unlock()
	_, err := s.db.ExecContext(ctx, `UPDATE ai_unsaved SET taken='', taken_at=iif(?,taken_at,0) WHERE request_id=? AND taken=?`, begun, id, by)
	return err
}

// drop gives up the changes of a run that nobody has taken or saved yet.
func (s *Service) drop(ctx context.Context, id string) error {
	s.keeping.Lock()
	defer s.keeping.Unlock()
	var taken string
	err := s.db.QueryRowContext(ctx, `DELETE FROM ai_unsaved WHERE request_id=? AND taken IN ('',?) RETURNING taken`, id, byServer).Scan(&taken)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	outcome := OutcomeSkipped
	if taken == byServer {
		outcome = OutcomePartial
	}
	_, err = s.db.ExecContext(ctx, `UPDATE ai_turns SET outcome=? WHERE request_id=? AND outcome=?`, outcome, id, OutcomePending)
	return err
}

// savedOf is what became of the changes that somebody has made already.
func (s *Service) savedOf(id string) (saved ChangesSaved, err error) {
	s.mu.Lock()
	if r := s.runs[id]; r != nil {
		saved.Error = r.unmade
	}
	s.mu.Unlock()
	saved.Outcome, err = s.outcomeOf(id)
	return saved, err
}

func (s *Service) outcomeOf(id string) (outcome Outcome, err error) {
	err = s.db.QueryRow(`SELECT outcome FROM ai_turns WHERE request_id=?`, id).Scan(&outcome)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return outcome, err
}

// saveChanges saves the changes of a run, unless that is done or a browser does it.
func (s *Service) saveChanges(id string) (saved ChangesSaved, err error) {
	defer survive("AI changes", func() { err = errFault })
	s.keeping.Lock()
	defer s.keeping.Unlock()
	var data, taken string
	var takenAt int64
	err = s.db.QueryRow(`SELECT changes,taken,taken_at FROM ai_unsaved WHERE request_id=?`, id).Scan(&data, &taken, &takenAt)
	if errors.Is(err, sql.ErrNoRows) || err == nil && taken != "" && taken != byServer {
		return s.savedOf(id)
	}
	if err != nil {
		return saved, err
	}
	var u unsaved
	if err := json.Unmarshal([]byte(data), &u); err != nil {
		return saved, err
	}
	if _, err := s.db.Exec(`UPDATE ai_unsaved SET taken=? WHERE request_id=?`, byServer, id); err != nil {
		return saved, err
	}
	var failure error
	saved.Outcome, failure = s.makeChanges(id, u, takenAt > 0)
	if failure != nil {
		saved.Error = failure.Error()
	}
	s.mu.Lock()
	if r := s.runs[id]; r != nil {
		r.unmade = saved.Error
	}
	s.mu.Unlock()
	if _, ok := errors.AsType[errUnwritable](failure); ok {
		return saved, nil // They wait for the next start.
	}
	tx, err := s.db.Begin()
	if err != nil {
		return saved, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`UPDATE ai_turns SET outcome=? WHERE request_id=? AND outcome=?`, saved.Outcome, id, OutcomePending); err != nil {
		return saved, err
	}
	if _, err = tx.Exec(`DELETE FROM ai_unsaved WHERE request_id=?`, id); err != nil {
		return saved, err
	}
	return saved, tx.Commit()
}

// errUnwritable tells that a change is fine, but could not be written, for example
// because the disk is full.
type errUnwritable struct{ path string }

func (e errUnwritable) Error() string {
	return e.path + " could not be saved. Folio tries it again when it starts."
}

// makeChanges checks all changes against what the run saw, and then makes them
// one after the other. Each is one operation with a name of its own, so doing it
// all again after a crash changes nothing twice. A browser that has begun gave its
// operations other names, so what it made shows only in the vault.
func (s *Service) makeChanges(id string, u unsaved, begun bool) (Outcome, error) {
	applied, failure := 0, error(nil)
	if u.Drawing {
		failure = errors.New("Marks can only be drawn on a picture while its note is open.")
	}
	list, reply := u.Changes, (*change)(nil)
	if n := len(list); n > 0 && list[n-1].Kind == changeKindReply {
		list, reply = list[:n-1], &list[n-1]
	}
	// Everything before the last one that is there was made before it.
	for i, c := range list {
		if s.isSaved(id, i) || begun && s.isThere(c) {
			applied = i + 1
		}
	}
	if applied == 0 {
		for _, c := range list {
			if err := s.check(c); err != nil {
				list, failure = nil, err
				break
			}
		}
	}
	for i := applied; i < len(list); i++ {
		if err := s.saveChange(id, i, list[i]); err != nil {
			if _, ok := errors.AsType[errUnwritable](err); ok {
				return OutcomePending, err
			}
			failure = err
			break
		}
		applied = i + 1
	}
	outcome := OutcomeApplied
	switch {
	case failure != nil && applied == 0:
		outcome = OutcomeSkipped
	case failure != nil:
		outcome = OutcomePartial
	}
	if reply != nil {
		said := &reply.Op.Thread.Messages[0]
		if failure != nil {
			said.Text = unmade[outcome] + " " + failure.Error()
		}
		// Without the discussion there is no place for an answer.
		if err := s.saveChange(id, len(u.Changes)-1, *reply); err != nil {
			log.Printf("ai reply: %v", err)
		}
	}
	return outcome, failure
}

// unmade is what the owner reads instead of an answer that says what was done.
var unmade = map[Outcome]string{
	OutcomeSkipped: "Changes skipped. Nothing was applied.",
	OutcomePartial: "Some changes were applied. Check the affected notes.",
}

// check compares a file with what the run saw. Text, canvases and discussions
// merge with what others did, so there the file only has to be there still. But an
// older version of a canvas would take away what others drew meanwhile.
func (s *Service) check(c change) error {
	seen := c.Seen
	if c.From != nil {
		seen = c.From
	}
	if seen == nil {
		return nil
	}
	now, ok := s.docs.Lookup(seen.ID)
	if !ok || now.Deleted && !seen.Deleted {
		return fmt.Errorf("%s is gone.", seen.Path)
	}
	same := true
	switch c.Kind {
	case ChangeKindMove:
		same = now.Path == seen.Path
	case ChangeKindTrash, ChangeKindRestore:
		same = now.Path == seen.Path && now.Hash == seen.Hash && now.Deleted == seen.Deleted
	case ChangeKindCopy, ChangeKindCreateCanvas:
		same = len(c.Data) > 0 || c.Revision > 0 || now.Hash == seen.Hash
	case ChangeKindEditCanvas:
		same = c.Revision == 0 || now.Hash == seen.Hash
	}
	if !same {
		return fmt.Errorf("%s changed at the same time.", seen.Path)
	}
	return nil
}

func operationOf(run string, number int) (id, request string) {
	id = fmt.Sprintf("%s-%d", run, number+1)
	return id, "assistant:" + id
}

func (s *Service) isSaved(run string, number int) bool {
	_, err := s.vault.Replay(operationOf(run, number))
	return err == nil
}

// isThere tells whether the vault looks as if a change was made already. All others leave no trace
// when they are made again: edits merge with the same ones, and a message, a shape of a canvas or a
// section has an ID or a name.
func (s *Service) isThere(c change) bool {
	var now vault.Entry
	known := false
	if c.Seen != nil {
		now, known = s.docs.Lookup(c.Seen.ID)
	}
	switch c.Kind {
	case ChangeKindCreateNote, ChangeKindCreateFile, ChangeKindCopy, ChangeKindCreateCanvas:
		_, taken := s.at(c.Path) // It was free for the run.
		return taken
	case ChangeKindMove:
		e, taken := s.at(c.Op.Path)
		return taken && (c.Seen == nil || e.ID == c.Seen.ID)
	case ChangeKindTrash:
		return known && now.Deleted
	case ChangeKindRestore:
		if c.Op.RestoreRevision == 0 {
			return known && !now.Deleted
		}
		f, older, err := version{c.Op.EntityID, c.Op.RestoreRevision}.open(s.docs)
		if err != nil {
			return false
		}
		f.Close()
		return known && !now.Deleted && older.Hash == now.Hash
	}
	return false
}

func (s *Service) saveChange(run string, number int, c change) error {
	if c.Kind == ChangeKindFold {
		return s.saveFolds(c)
	}
	if c.Kind == ChangeKindResize {
		return s.saveSizes(c)
	}
	if c.Kind == ChangeKindSpelling {
		return s.saveSpelling(c)
	}
	op := c.Op
	op.OpID, op.RequestHash = operationOf(run, number)
	if _, err := s.vault.Replay(op.OpID, op.RequestHash); err == nil {
		return nil
	}
	now := time.Now().UTC()
	op.DeviceID, op.DeviceSequence, op.EditedAt, op.Source = "assistant", now.UnixMicro(), now, vault.SourceAssistant
	if op.BaseRevision > 0 && !c.At.IsZero() {
		op.EditedAt = c.At // The changes of an answer never win because it came late.
	}

	current, there := s.docs.Lookup(op.EntityID)
	if !there && op.Kind != vault.OpKindCreate && !(op.Kind == vault.OpKindAsset && c.Kind != ChangeKindEditFile && c.Kind != ChangeKindEditCanvas) {
		// A folder that came along with another file has no name but its path.
		if current, there = s.at(c.Path); !there {
			return fmt.Errorf("%s is gone.", c.Path)
		}
		op.EntityID = current.ID
	}
	switch op.Kind {
	case vault.OpKindCreate:
		op.Path = c.Path
		if op.FileKind == vault.KindFolder {
			if e, ok := s.at(c.Path); ok && e.Kind == vault.KindFolder {
				return nil
			}
		}
	case vault.OpKindEdit:
		op.Path, op.OwnBase = current.Path, true
		if c.Seen != nil {
			op.Path = c.Seen.Path // Its links start there.
		}
		// Another answer can have written at the same place. The links of its words start where the
		// note is now.
		if doc, err := s.docs.Read(op.EntityID); err == nil && op.BaseText != nil && op.Path == doc.Path {
			base, text := merge.Beside(*op.BaseText, doc.Text, op.Text)
			op.BaseText, op.Text = &base, text
		}
	case vault.OpKindMove, vault.OpKindTrash:
		op.BaseRevision = current.Revision
		if c.Kind == ChangeKindIcon {
			op.Path, op.Icon = current.Path, &vault.Icon{Data: c.Data} // The note stays where it is.
		}
	case vault.OpKindRestore:
		op.BaseRevision = current.Revision
		if op.RestoreRevision == 0 {
			op.Path = c.Path
		}
	case vault.OpKindAsset:
		op.Path = c.Path
		if there {
			op.Path = current.Path
		}
		if op.Data = c.Data; len(op.Data) == 0 && c.From != nil {
			var err error
			if op.Data, err = s.contentOf(*c.From, c.Revision); err != nil {
				return err
			}
		}
	case vault.OpKindThread:
		op.BaseRevision = current.Revision
		thread, err := s.threadNow(op, c.Anchored)
		if err != nil || thread == nil {
			return err
		}
		op.Thread, op.OwnBase = thread, c.Anchored
	}
	_, err := s.vault.Apply(op)
	switch {
	case err == nil:
		return nil
	case errors.Is(err, vault.ErrRejected), errors.Is(err, vault.ErrStale), errors.Is(err, vault.ErrNotFound):
		return fmt.Errorf("%s could not be saved. Something else is there, or changed at the same time.", c.Path)
	}
	log.Printf("ai run: %v", err)
	return errUnwritable{c.Path}
}

// saveFolds collapses and opens sections. Doing it again after a crash changes nothing.
func (s *Service) saveFolds(c change) error {
	e, there := s.docs.Lookup(c.Op.EntityID)
	if !there || e.Deleted {
		return fmt.Errorf("%s is gone.", c.Path)
	}
	if err := s.vault.SaveFolds(e.ID, c.Folds); err != nil {
		log.Printf("ai run: %v", err)
		return errUnwritable{c.Path}
	}
	return nil
}

// saveSizes updates block sizes in folio_sizes. Doing it again after a crash changes nothing.
func (s *Service) saveSizes(c change) error {
	e, there := s.docs.Lookup(c.Op.EntityID)
	if !there || e.Deleted {
		return fmt.Errorf("%s is gone.", c.Path)
	}
	if err := s.vault.ChangeSizes(c.Sizes); err != nil {
		log.Printf("ai run: %v", err)
		return errUnwritable{c.Path}
	}
	return nil
}

// saveSpelling updates per-note or global spell check in folio_state.
func (s *Service) saveSpelling(c change) error {
	if c.Spelling == nil {
		return nil
	}
	entry := ""
	if c.Op.EntityID != "" || c.Path != "" {
		e, there := s.docs.Lookup(c.Op.EntityID)
		if !there && c.Path != "" {
			e, there = s.at(c.Path)
		}
		if !there || e.Deleted {
			return fmt.Errorf("%s is gone.", c.Path)
		}
		entry = e.ID
	}
	change := vault.SpellingStateChange(entry, *c.Spelling)
	if err := s.vault.ChangeState("assistant", []vault.StateChange{change}, time.Now()); err != nil {
		log.Printf("ai run: %v", err)
		return errUnwritable{c.Path}
	}
	return nil
}

// addFile saves a picture or what came from the web as a new file. When that worked but
// the server stopped right after it, the run makes another one, and the cleanup takes this.
func (s *Service) addFile(name string, data []byte) (vault.Entry, error) {
	var random [16]byte
	rand.Read(random[:])
	now, id := time.Now().UTC(), hex.EncodeToString(random[:])
	op := vault.Operation{
		Kind: vault.OpKindAsset, EntityID: id, Path: name, Data: data, OpID: "picture-" + id,
		DeviceID: "assistant", DeviceSequence: now.UnixMicro(), EditedAt: now, Source: vault.SourceAssistant,
	}
	if vault.FileKind(name) == vault.KindNote {
		op.Kind, op.FileKind, op.Data, op.Text = vault.OpKindCreate, vault.KindNote, nil, string(data)
	}
	done, err := s.vault.Apply(op)
	return done.Entry, err
}

// contentOf reads an attachment to copy it, or one of its older versions.
func (s *Service) contentOf(e vault.Entry, revision int64) ([]byte, error) {
	f, now, err := version{e.ID, revision}.open(s.docs)
	if err != nil {
		return nil, fmt.Errorf("%s is gone.", e.Path)
	}
	defer f.Close()
	if revision == 0 && now.Hash != e.Hash {
		return nil, fmt.Errorf("%s changed at the same time.", e.Path)
	}
	return io.ReadAll(f)
}

// threadNow brings a discussion to where the run left it, with what others said
// meanwhile. There is none for one that should be deleted and is gone already.
func (s *Service) threadNow(op vault.Operation, anchored bool) (*vault.Thread, error) {
	doc, err := s.docs.Read(op.EntityID)
	if err != nil {
		return nil, errVault
	}
	t := *op.Thread
	t.DocumentID = doc.ID
	at := slices.IndexFunc(doc.Threads, func(live vault.Thread) bool { return live.ID == t.ID })
	if at < 0 {
		if op.DeleteThread {
			return nil, nil
		}
		if !anchored {
			return nil, errors.New("A discussion is gone.")
		}
		return &t, nil
	}
	live := doc.Threads[at]
	if op.DeleteThread {
		return &live, nil
	}
	next := live
	next.Messages = slices.Clone(live.Messages)
	for _, m := range t.Messages {
		if !slices.ContainsFunc(live.Messages, func(old vault.Message) bool { return old.ID == m.ID }) {
			next.Messages = append(next.Messages, m)
		}
	}
	if anchored {
		next.From, next.To, next.Quote, next.Visible, next.Prefix, next.Suffix = t.From, t.To, t.Quote, t.Visible, t.Prefix, t.Suffix
	}
	// Only the text decides whether a passage is still there.
	lost := !anchored && t.Status != vault.ThreadStatusResolved && live.Status == vault.ThreadStatusDetached
	if !lost && t.Status != "" && t.Status != vault.ThreadStatusDetached {
		next.Status = t.Status
	}
	next.UpdatedAt = op.EditedAt
	return &next, nil
}
