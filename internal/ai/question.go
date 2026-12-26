package ai

import (
	"context"
	"crypto/rand"
	"encoding/json/v2"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"

	"folio/internal/tools"
	"folio/internal/wire"
)

// The assistant can ask the owner something while it works. The question shows in the
// chat, with a few choices, each maybe with a view of what it means, or with a small
// tool in which the owner sets the answer. The run waits as long as it takes, also when
// the server starts again meanwhile, and goes on with the answer.

const (
	maxChoices      = 6
	questionBytes   = 2000
	labelBytes      = 200
	remarkBytes     = 600
	choiceViewBytes = 16 << 10
	viewBytes       = 256 << 10
)

var askOwner = tools.DefineWith(tools.Tool{
	Name: "ask_owner",
	Description: "Ask the owner in the middle of your work, and get the answer as the result. It can take hours, so ask early, and make no call beside it that depends on the answer. " +
		"One question at a time. Give 2 to 5 choices, the one that you would take first, or in their place a view. The owner can always answer in their own words or leave it to you, so offer neither. " +
		"Show what words describe badly: a look, a layout, a style, a place, data. Load the topic widgets of guide before you write HTML.",
	Activity: "Waiting for your answer…", Did: "Asked",
}, tools.SchemaOf(`{"type":"object","additionalProperties":false,"required":["question"],"properties":{
  "question":{"type":"string","description":"One short, clear sentence"},
  "choices":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["label"],"properties":{
    "label":{"type":"string","description":"A few words"},
    "description":{"type":"string","description":"One line, if the label doesn't say it all"},
    "view":{"type":"string","description":"Markdown that shows this choice on a card about 220 pixels wide: for a look or a layout a drawing of it in an html-embed block, without controls, else a picture, a small table or a sample of the text. For all choices or none"}
  }}},
  "several":{"type":"boolean","description":"The owner can take more than one"},
  "view":{"type":"string","description":"HTML of a small tool in which the owner sets the answer, such as sliders, a map or a timeline, written like a widget. Its only function of folio is folio.setAnswer(text): call it at the start and after each change with all that is set, in plain words. Folio shows the text with a button that sends it, so make none"}
}}`), func(_ *tools.Call, in OwnerQuestion) (tools.Fields, error) {
	return tools.Fields{"asked": in}, in.check()
})

// check tells the model what is wrong with a question.
func (q OwnerQuestion) check() error {
	wrong := func(text string) error { return problem("invalid_arguments", text) }
	switch {
	case strings.TrimSpace(q.Text) == "" || len(q.Text) > questionBytes:
		return wrong("Ask one short question.")
	case (len(q.Choices) > 0) == (strings.TrimSpace(q.View) != ""):
		return wrong("Give either choices or a view. A question without them belongs in your answer.")
	case q.View != "" && (len(q.View) > viewBytes || q.Several):
		return wrong("A view has at most 256 KiB, and several is only for choices.")
	case q.View == "" && (len(q.Choices) < 2 || len(q.Choices) > maxChoices):
		return wrong("Give 2 to 5 choices.")
	}
	seen := map[string]bool{}
	for _, c := range q.Choices {
		switch {
		case strings.TrimSpace(c.Label) == "" || len(c.Label) > labelBytes || seen[c.Label]:
			return wrong("Each choice needs a short label of its own.")
		case len(c.Description) > remarkBytes || len(c.View) > choiceViewBytes:
			return wrong("A description is one line, and a view at most 16 KiB.")
		}
		seen[c.Label] = true
	}
	return nil
}

// takes tells whether an answer fits the question: it has one thing, and that can be
// chosen or set there.
func (q OwnerQuestion) takes(a OwnerAnswer) bool {
	given := 0
	for _, is := range []bool{len(a.Chosen) > 0, a.Words != "", a.Set != "", a.Decide} {
		if is {
			given++
		}
	}
	has := func(label string) bool {
		return slices.ContainsFunc(q.Choices, func(c Choice) bool { return c.Label == label })
	}
	for i, label := range a.Chosen {
		if !has(label) || slices.Contains(a.Chosen[:i], label) {
			return false
		}
	}
	return given == 1 && (len(a.Chosen) < 2 || q.Several) && (a.Set == "" || q.View != "")
}

// fields are what the model gets.
func (a OwnerAnswer) fields() tools.Fields {
	switch {
	case a.Decide:
		return tools.Fields{"decide": "The owner leaves this to you. Say in your answer what you took."}
	case a.Words != "":
		return tools.Fields{"words": a.Words}
	case a.Set != "":
		return tools.Fields{"set": a.Set}
	}
	return tools.Fields{"chosen": a.Chosen}
}

// questionOf is an answered question for the list of what the assistant did. It shows
// above the answer.
func questionOf(arguments string, r result) Activity {
	var q OwnerQuestion
	var a struct {
		Chosen             []string
		Words, Set, Decide string
	}
	_ = json.Unmarshal([]byte(arguments), &q)
	_ = json.Unmarshal([]byte(r.Content), &a, json.MatchCaseInsensitiveNames(true))
	one := Activity{Kind: ActivityKindQuestion, Text: askOwner.Did, Query: q.Text, Waited: r.Waited}
	switch {
	case a.Decide != "":
		one.Note = "You decide"
	case a.Words != "":
		one.Note = a.Words
	case a.Set != "":
		one.Note = a.Set
	default:
		one.Note = strings.Join(a.Chosen, ", ")
	}
	return one
}

// asking is how a run asks the owner. A scheduled task has none of it.
type asking struct {
	consult func(context.Context, OwnerQuestion) (OwnerAnswer, error)
	pausing func(since time.Time) error // saves that the current call waits
	asked   time.Time                   // when it began to, before the server started again
	waited  int                         // the seconds that the owner took for it
}

// asksOwner tells whether a question is among the calls of a step.
func asksOwner(calls []toolCall) bool {
	return slices.ContainsFunc(calls, func(call toolCall) bool { return call.Function.Name == askOwner.Name })
}

// put asks the owner and waits for the answer. The journal has when that began, so that
// the time until then doesn't count as work after a restart either.
func (w *work) put(ctx context.Context, q OwnerQuestion) (tools.Fields, error) {
	if w.consult == nil {
		return nil, problem("no_owner", "Nobody is there to answer.")
	}
	since := w.asked
	if w.asked = (time.Time{}); since.IsZero() {
		since = time.Now()
	}
	if err := w.pausing(since); err != nil {
		return nil, err
	}
	answer, err := w.consult(ctx, q)
	if err != nil {
		return nil, err
	}
	w.waited = int(time.Since(since).Seconds())
	return answer.fields(), nil
}

// consult sends a question to the owner. It has no time limit.
func (s *Service) consult(ctx context.Context, r *run, job *work, q OwnerQuestion) (OwnerAnswer, error) {
	// The server can start again any number of times until then.
	if _, err := s.db.Exec(`UPDATE ai_runs SET attempts=1 WHERE request_id=?`, job.ID); err != nil {
		log.Printf("ai run: %v", err)
		return OwnerAnswer{}, errHistory
	}
	q.ID = rand.Text()
	answers := make(chan OwnerAnswer, 1)
	s.mu.Lock()
	r.asked, r.answers = &q, answers
	r.append(RunEvent{Question: &q})
	number := len(r.frames)
	s.mu.Unlock()
	n := s.noticeOf(job)
	n.Text = short(q.Text, noticeBytes)
	defer s.awaitOwner(ctx, r, number, n)()
	select {
	case answer := <-answers:
		return answer, nil
	case <-ctx.Done():
		return OwnerAnswer{}, ctx.Err()
	}
}

// answerQuestion takes the owner's answer to a question of a run.
func (s *Service) answerQuestion(w http.ResponseWriter, req *http.Request) {
	var answer OwnerAnswer
	if !wire.Read(w, req, &answer, maxAddition) {
		return
	}
	answer.Words, answer.Set = strings.TrimSpace(answer.Words), strings.TrimSpace(answer.Set)
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.runs[req.PathValue("id")]
	if r == nil || r.asked == nil || r.asked.ID != req.PathValue("question") {
		wire.Fail(w, 404, notWaiting)
		return
	}
	if !r.asked.takes(answer) {
		refuse(w, errRequest)
		return
	}
	r.answers <- answer
	r.asked = nil
	r.seen = len(r.frames)
	wire.Write(w, 200, wire.Ack{OK: true})
}
