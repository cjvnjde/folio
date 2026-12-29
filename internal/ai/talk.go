package ai

import (
	"encoding/json/v2"
	"log"
	"net/http"
	"strings"

	"folio/internal/vault"
	"folio/internal/wire"
)

// The owner can add to a message while the assistant works on it. The model gets
// that with its next step, and an answer that comes before is not the last one. So
// everything that the server took is also read.

const (
	maxAddition = 256 << 10
	between     = "\n\n"
)

// talk is what the owner said in a chat for one run. The lock of the service guards it.
type talk struct {
	prompt string
	added  []Addition
	heard  int  // how many of them the model has
	open   bool // whether it can get more
}

func (t *talk) message() *RunMessage {
	m := &RunMessage{Prompt: t.prompt, Added: []string{}}
	for _, a := range t.added {
		m.Prompt += between + a.Prompt
		m.Added = append(m.Added, a.ID)
	}
	return m
}

func (t *talk) take(most int) []Addition {
	list := t.added[t.heard:]
	if most >= 0 && most < len(list) {
		list = list[:most]
	}
	t.heard += len(list)
	return list
}

func (t *talk) end() bool {
	if t.heard < len(t.added) {
		return false
	}
	t.open = false
	return true
}

func (t *talk) has(id string) bool {
	for _, a := range t.added {
		if a.ID == id {
			return true
		}
	}
	return false
}

// hearing is how a run gets to know what was added. A scheduled task has none of it.
type hearing struct {
	more func(most int) []Addition
	over func() bool
}

// hear gives the model what the owner added since its last answer.
func (w *work) hear() error {
	if w.more == nil {
		return nil
	}
	for _, a := range w.more(w.journal.hears()) {
		text, err := json.Marshal(input{Instruction: a.Prompt, AboutChats: explainLinks(a.Prompt)})
		if err != nil {
			return errProvider
		}
		w.toolHistory = append(w.toolHistory, message{Role: "user", Content: string(text)})
		w.Prompt += between + a.Prompt
		w.journal.heard++
	}
	return nil
}

// finished tells whether an answer is the last one.
func (w *work) finished() bool { return w.over == nil || w.over() }

// goOn keeps an answer that is not the last one.
func (w *work) goOn(answer completion, reply string) error {
	w.writtenBytes += len(reply)
	w.toolHistory = append(w.toolHistory, message{Role: "assistant", Content: reply})
	if len(answer.ToolCalls) > 0 {
		return nil // It is saved with its calls.
	}
	return w.journal.answered(answer)
}

// hears is how many additions the model got before its next answer, if that is
// known, or -1.
func (j *journal) hears() int {
	if j == nil || len(j.before) == 0 {
		return -1
	}
	return j.before[0].Heard
}

// add takes an addition to the message of a run.
func (s *Service) add(w http.ResponseWriter, req *http.Request) {
	var q Addition
	if !wire.Read(w, req, &q, maxAddition) {
		return
	}
	if q.Prompt = strings.TrimSpace(q.Prompt); q.Prompt == "" || !vault.ValidID(q.ID) {
		refuse(w, errRequest)
		return
	}
	// It is saved first, because the model must not get what a restart would lose.
	id := req.PathValue("id")
	if _, err := s.db.ExecContext(req.Context(), `INSERT INTO ai_added(request_id,id,prompt) SELECT request_id,?,? FROM ai_runs WHERE request_id=? AND error='' ON CONFLICT DO NOTHING`, q.ID, q.Prompt, id); err != nil {
		log.Printf("ai run: %v", err)
		refuse(w, errHistory)
		return
	}
	s.mu.Lock()
	r := s.runs[id]
	again := r != nil && r.has(q.ID) // The browser got no answer the first time.
	taken := again || r != nil && r.open && !r.done
	if taken && !again {
		r.added = append(r.added, q)
		r.append(RunEvent{Message: r.message()})
	}
	s.mu.Unlock()
	if !taken {
		if _, err := s.db.ExecContext(req.Context(), `DELETE FROM ai_added WHERE request_id=? AND id=?`, id, q.ID); err != nil {
			log.Printf("ai run: %v", err)
		}
		refuse(w, errLate)
		return
	}
	wire.Write(w, 200, wire.Ack{OK: true})
}

// addedTo reads what was added to a run before the server stopped.
func (s *Service) addedTo(id string) ([]Addition, error) {
	rows, err := s.db.Query(`SELECT id,prompt FROM ai_added WHERE request_id=? ORDER BY seq`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Addition
	for rows.Next() {
		var a Addition
		if err := rows.Scan(&a.ID, &a.Prompt); err != nil {
			return nil, err
		}
		list = append(list, a)
	}
	return list, rows.Err()
}
