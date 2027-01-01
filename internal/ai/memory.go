package ai

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"folio/internal/tools"
	"folio/internal/vault"
	"folio/internal/wire"
)

// The assistant has two things for every chat: the instructions that the owner
// wrote, and a memory of short lines, one fact each. A line can have details, a longer
// text that the assistant opens when it needs it. The owner can read and change all of
// it in the settings.
//
// Both are in the state database and not in the vault. They are about the owner
// and not about a note, and agents that connect to Folio don't get them.
const memorySchema = `
CREATE TABLE IF NOT EXISTS ai_memories (
 seq INTEGER PRIMARY KEY,
 id TEXT NOT NULL UNIQUE,
 text TEXT NOT NULL,
 at INTEGER NOT NULL,
 details TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ai_personal (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 instructions TEXT NOT NULL,
 remember INTEGER NOT NULL,
 ask_first INTEGER NOT NULL DEFAULT 0,
 log_calls INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO ai_personal(singleton,instructions,remember) VALUES (1,'',1);`

// The instructions and all lines go along with each message, the details don't.
const (
	maxInstructions = 4000 // characters
	maxMemory       = 300  // characters of a line
	maxDetails      = 4000 // characters
	maxMemories     = 200
)

func openMemory(db *sql.DB) error {
	if _, err := db.Exec(memorySchema); err != nil {
		return err
	}
	if _, err := ensureColumn(db, "ai_memories", "details", `TEXT NOT NULL DEFAULT ''`); err != nil {
		return err
	}
	if _, err := ensureColumn(db, "ai_personal", "ask_first", `INTEGER NOT NULL DEFAULT 0`); err != nil {
		return err
	}
	_, err := ensureColumn(db, "ai_personal", "log_calls", `INTEGER NOT NULL DEFAULT 0`)
	return err
}

// personal is what the owner wrote and what the assistant remembers, the oldest
// line first.
func (s *Service) personal(ctx context.Context) (p Personal, err error) {
	if err = s.db.QueryRowContext(ctx, `SELECT instructions,remember,ask_first,log_calls FROM ai_personal`).Scan(&p.Instructions, &p.Remember, &p.AskFirst, &p.LogCalls); err != nil {
		return p, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id,text,details,at FROM ai_memories ORDER BY seq`)
	if err != nil {
		return p, err
	}
	defer rows.Close()
	p.Memories = []Memory{}
	for rows.Next() {
		var m Memory
		var at int64
		if err := rows.Scan(&m.ID, &m.Text, &m.Details, &at); err != nil {
			return p, err
		}
		m.At = time.UnixMilli(at).UTC()
		p.Memories = append(p.Memories, m)
	}
	return p, rows.Err()
}

func (s *Service) getPersonal(w http.ResponseWriter, r *http.Request) {
	p, err := s.personal(r.Context())
	if err != nil {
		refuseMemory(w, err)
		return
	}
	wire.Write(w, 200, p)
}

func (s *Service) putPersonal(w http.ResponseWriter, r *http.Request) {
	var q PersonalChange
	if !wire.Read(w, r, &q, 64<<10) {
		return
	}
	if q.Instructions != nil {
		*q.Instructions = strings.TrimSpace(*q.Instructions)
		if utf8.RuneCountInString(*q.Instructions) > maxInstructions {
			wire.Fail(w, 400, fmt.Sprintf("Instructions can have up to %d characters.", maxInstructions))
			return
		}
	}
	if _, err := s.db.ExecContext(r.Context(), `UPDATE ai_personal SET instructions=COALESCE(?,instructions),remember=COALESCE(?,remember),ask_first=COALESCE(?,ask_first),log_calls=COALESCE(?,log_calls)`, q.Instructions, q.Remember, q.AskFirst, q.LogCalls); err != nil {
		refuseMemory(w, err)
		return
	}
	if q.LogCalls != nil {
		s.callLog.setEnabled(*q.LogCalls)
	}
	if q.AskFirst != nil {
		s.tasks.changed.Ring()
	}
	s.getPersonal(w, r)
}

// putMemory adds a line, or changes it.
func (s *Service) putMemory(w http.ResponseWriter, r *http.Request) {
	var q MemoryText
	if !wire.Read(w, r, &q, 64<<10) {
		return
	}
	id, text := r.PathValue("id"), oneLine(q.Text)
	switch {
	case !vault.ValidID(id) || text == "":
		refuse(w, errRequest)
		return
	case utf8.RuneCountInString(text) > maxMemory:
		wire.Fail(w, 400, fmt.Sprintf("A line can have up to %d characters.", maxMemory))
		return
	}
	if q.Details != nil {
		*q.Details = tidy(*q.Details)
		if utf8.RuneCountInString(*q.Details) > maxDetails {
			wire.Fail(w, 400, fmt.Sprintf("Details can have up to %d characters.", maxDetails))
			return
		}
	}
	now := time.Now()
	saved := Memory{ID: id, Text: text, At: now.UTC().Truncate(time.Millisecond)}
	err := s.db.QueryRowContext(r.Context(), `INSERT INTO ai_memories(id,text,at,details) SELECT ?1,?2,?3,COALESCE(?4,'') WHERE EXISTS(SELECT 1 FROM ai_memories WHERE id=?1) OR (SELECT COUNT(*) FROM ai_memories)<?5 ON CONFLICT(id) DO UPDATE SET text=excluded.text,at=excluded.at,details=COALESCE(?4,details) RETURNING details`,
		id, text, now.UnixMilli(), q.Details, maxMemories).Scan(&saved.Details)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		wire.Fail(w, 409, "The memory is full. Delete a line first.")
	case err != nil:
		refuseMemory(w, err)
	default:
		wire.Write(w, 200, saved)
	}
}

func (s *Service) deleteMemory(w http.ResponseWriter, r *http.Request) {
	if _, err := s.db.ExecContext(r.Context(), `DELETE FROM ai_memories WHERE id=?`, r.PathValue("id")); err != nil {
		refuseMemory(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func refuseMemory(w http.ResponseWriter, err error) {
	log.Printf("ai memory: %v", err)
	wire.Fail(w, 500, "The memory can't be read or changed.")
}

func oneLine(text string) string { return strings.Join(strings.Fields(text), " ") }

func tidy(details string) string {
	return strings.TrimSpace(strings.ReplaceAll(details, "\r\n", "\n"))
}

// memory is what a run remembers of the owner, with what it saves and forgets.
type memory struct {
	lines  []Memory
	readAt time.Time // when the lines were like this
	kept   []Remembered
}

// remembering is whether the run can change the memory. Only the chat can: there
// the owner sees what was saved, under the answer.
func (w *work) remembering() bool {
	return w.inChat() && w.target == nil && w.owner.Remember
}

var rememberTool = tools.Define(tools.Tool{
	Name:        "remember",
	Description: "Save what many later chats need, or the owner asks you to remember. Never call it without that. With id, change that line. With only id, forget it.",
	Activity:    "Remembering…", Needs: []tools.Scope{tools.Write}, Changes: true,
}, func(c *tools.Call, in struct {
	Text    string  `json:"text,omitempty" jsonschema:"Short, names what is in details"`
	Details *string `json:"details,omitempty" jsonschema:"Stay if left out"`
	ID      string  `json:"id,omitempty"`
}) (tools.Fields, error) {
	r, ok := c.Changes.(recorder)
	if !ok {
		return nil, problem("unsupported", "The memory can only be changed in a chat.")
	}
	text := oneLine(in.Text)
	if text == "" {
		at := r.lineAt(in.ID)
		if at < 0 || in.Details == nil || tidy(*in.Details) == "" {
			return r.forget(in.ID)
		}
		text = r.lines[at].Text
	}
	return r.remember(in.ID, text, in.Details)
})

// readMemory opens the details of a line. A run has it only when there are some.
var readMemory = tools.Define(tools.Tool{
	Name:        "read_memory",
	Description: "Open the details of a line of memory with more. Do it before you do what the line is about, and before you change them.",
	Activity:    "Remembering…", Did: "Read memory", Needs: []tools.Scope{tools.Read},
}, func(c *tools.Call, in struct {
	ID string `json:"id"`
}) (tools.Fields, error) {
	r, ok := c.Changes.(recorder)
	if !ok {
		return nil, errNoLine
	}
	at := r.lineAt(in.ID)
	if at < 0 {
		return nil, errNoLine
	}
	return tools.Fields{"text": r.lines[at].Text, "details": r.lines[at].Details}, nil
})

func (r recorder) remember(id, text string, details *string) (tools.Fields, error) {
	if utf8.RuneCountInString(text) > maxMemory {
		return nil, problem("invalid_arguments", fmt.Sprintf("A line can have %d characters. Save one short fact at a time, and what is longer as details.", maxMemory))
	}
	if details != nil {
		*details = tidy(*details)
		if utf8.RuneCountInString(*details) > maxDetails {
			return nil, problem("invalid_arguments", fmt.Sprintf("Details can have %d characters. Shorten them.", maxDetails))
		}
	}
	same := slices.IndexFunc(r.lines, func(m Memory) bool { return m.Text == text })
	if same >= 0 && id != "" && r.lines[same].ID != id {
		return nil, problem("exists", "The line "+r.lines[same].ID+" says this already. If this one has nothing else to say, forget it.")
	}
	if same >= 0 && (details == nil || *details == r.lines[same].Details) {
		return tools.Fields{"id": r.lines[same].ID, "known": true}, nil
	}
	at := same
	if id != "" {
		if at = r.lineAt(id); at < 0 {
			return nil, errNoLine
		}
	}
	if at < 0 {
		if len(r.lines) >= maxMemories {
			return nil, problem("full", "The memory is full. Replace or forget a line that matters less.")
		}
		r.count++
		at = len(r.lines)
		r.lines = append(r.lines, Memory{ID: fmt.Sprintf("%s-%d", r.run, r.count)})
	}
	line := &r.lines[at]
	line.Text = text
	if details != nil {
		line.Details = *details
	}
	r.keep(Remembered{ID: line.ID, Text: line.Text, Details: line.Details})
	return tools.Fields{"id": line.ID}, nil
}

func (r recorder) forget(id string) (tools.Fields, error) {
	at := r.lineAt(id)
	if at < 0 {
		return nil, errNoLine
	}
	text := r.lines[at].Text
	r.lines = slices.Delete(r.lines, at, at+1)
	if r.isNew(id) {
		r.kept = slices.DeleteFunc(r.kept, func(m Remembered) bool { return m.ID == id })
	} else {
		r.keep(Remembered{ID: id, Text: text, Forgotten: true})
	}
	return tools.Fields{"forgotten": text}, nil
}

var errNoLine = problem("not_found", "There is no such line in memory.")

// hasDetails is whether a line has more than what goes along with each message.
func (c *changes) hasDetails() bool {
	return slices.ContainsFunc(c.lines, func(m Memory) bool { return m.Details != "" })
}

func (c *changes) lineAt(id string) int {
	return slices.IndexFunc(c.lines, func(m Memory) bool { return m.ID == id })
}

// isNew tells whether this run added a line.
func (c *changes) isNew(id string) bool { return strings.HasPrefix(id, c.run+"-") }

// keep notes the last thing that happened to a line.
func (c *changes) keep(m Remembered) {
	c.kept = append(slices.DeleteFunc(c.kept, func(other Remembered) bool { return other.ID == m.ID }), m)
}

// saveMemory saves what a run remembers and forgets. What the owner deleted
// meanwhile doesn't come back, and a line that they changed stays as it is.
func (c *changes) saveMemory(tx *sql.Tx, now time.Time) error {
	for _, m := range c.kept {
		var err error
		switch {
		case m.Forgotten:
			_, err = tx.Exec(`DELETE FROM ai_memories WHERE id=? AND at<=?`, m.ID, c.readAt.UnixMilli())
		case c.isNew(m.ID):
			_, err = tx.Exec(`INSERT INTO ai_memories(id,text,at,details) VALUES (?,?,?,?)`, m.ID, m.Text, now.UnixMilli(), m.Details)
		default:
			_, err = tx.Exec(`UPDATE ai_memories SET text=?,details=?,at=? WHERE id=? AND at<=?`, m.Text, m.Details, now.UnixMilli(), m.ID, c.readAt.UnixMilli())
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// savedMemory is what the chat keeps of that: only the names of lines that are
// there, because the owner can change them.
func (c *changes) savedMemory() []Remembered {
	list := slices.Clone(c.kept)
	for i := range list {
		if !list[i].Forgotten {
			list[i].Text, list[i].Details = "", ""
		}
	}
	return list
}

// remembered are the lines that an answer saved, as they are now.
func remembered(saved []Remembered, now map[string]Memory) []Remembered {
	for i := range saved {
		if !saved[i].Forgotten {
			line := now[saved[i].ID]
			saved[i].Text, saved[i].Details = line.Text, line.Details
		}
	}
	return slices.DeleteFunc(saved, func(m Remembered) bool { return m.Text == "" })
}
