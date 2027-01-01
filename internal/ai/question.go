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
	maxFields       = 6
	questionBytes   = 2000
	fieldIDBytes    = 64
	labelBytes      = 200
	remarkBytes     = 600
	fieldValueBytes = 4000
	fieldAnswerCap  = 16 << 10
	choiceViewBytes = 16 << 10
	viewBytes       = 256 << 10
)

var askOwner = tools.DefineWith(tools.Tool{
	Name: "ask_owner",
	Description: "Ask the owner mid-run and wait for their answer (ask early; make no dependent call beside it). " +
		"Give choices (radios, checkboxes with several, or cards with view), fields (1–6 radios, checkboxes, text or textarea inputs in one form), or an HTML view. " +
		"The owner can always type in chat or pick You decide. Load guide topic widgets before HTML.",
	Activity: "Waiting for your answer…", Did: "Asked",
}, tools.SchemaOf(`{"type":"object","additionalProperties":false,"required":["question"],"properties":{
  "question":{"type":"string"},
  "choices":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["label"],"properties":{
    "label":{"type":"string"},
    "description":{"type":"string"},
    "view":{"type":"string","description":"Markdown card (~220px): html-embed drawing, image, table, or sample"}
  }}},
  "several":{"type":"boolean","description":"Multi-select"},
  "other":{"type":"boolean","description":"Add Other input"},
  "fields":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["id","label","kind"],"properties":{
    "id":{"type":"string"},
    "label":{"type":"string"},
    "kind":{"type":"string","enum":["radio","checkbox","text","textarea"]},
    "choices":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["label"],"properties":{
      "label":{"type":"string"},
      "description":{"type":"string"},
      "view":{"type":"string"}
    }}},
    "other":{"type":"boolean"},
    "placeholder":{"type":"string"},
    "value":{"type":"string"},
    "optional":{"type":"boolean"}
  }}},
  "view":{"type":"string","description":"HTML widget"}
}}`), func(_ *tools.Call, in OwnerQuestion) (tools.Fields, error) {
	return tools.Fields{"asked": in}, in.check()
})

func checkChoices(choices []Choice) error {
	wrong := func(text string) error { return problem("invalid_arguments", text) }
	if len(choices) < 2 || len(choices) > maxChoices {
		return wrong("Give 2 to 6 choices.")
	}
	seen := map[string]bool{}
	for _, c := range choices {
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

// check tells the model what is wrong with a question.
func (q OwnerQuestion) check() error {
	wrong := func(text string) error { return problem("invalid_arguments", text) }
	if strings.TrimSpace(q.Text) == "" || len(q.Text) > questionBytes {
		return wrong("Ask one short question.")
	}
	hasChoices, hasFields, hasView := len(q.Choices) > 0, len(q.Fields) > 0, strings.TrimSpace(q.View) != ""
	modes := 0
	for _, has := range []bool{hasChoices, hasFields, hasView} {
		if has {
			modes++
		}
	}
	if modes != 1 {
		return wrong("Give choices, fields, or a view — not more than one. A question without them belongs in your answer.")
	}
	switch {
	case hasView:
		if len(q.View) > viewBytes || q.Several || q.Other {
			return wrong("A view has at most 256 KiB, and several/other are only for choices.")
		}
	case hasChoices:
		return checkChoices(q.Choices)
	case hasFields:
		if q.Several || q.Other {
			return wrong("Set kind and other on each field instead of at the top level.")
		}
		if len(q.Fields) > maxFields {
			return wrong("Give 1 to 6 fields.")
		}
		seen := map[string]bool{}
		for _, f := range q.Fields {
			switch {
			case strings.TrimSpace(f.ID) == "" || len(f.ID) > fieldIDBytes || seen[f.ID]:
				return wrong("Each field needs a short id of its own.")
			case strings.TrimSpace(f.Label) == "" || len(f.Label) > labelBytes:
				return wrong("Each field needs a short label.")
			case len(f.Placeholder) > remarkBytes || len(f.Value) > fieldValueBytes:
				return wrong("Placeholder or default value is too long.")
			}
			seen[f.ID] = true
			switch f.Kind {
			case QuestionFieldRadio, QuestionFieldCheckbox:
				if f.Value != "" {
					return wrong("Default value is only for text and textarea fields.")
				}
				if err := checkChoices(f.Choices); err != nil {
					return err
				}
			case QuestionFieldText, QuestionFieldTextarea:
				if len(f.Choices) > 0 || f.Other {
					return wrong("Text fields can't have choices or other.")
				}
			default:
				return wrong("Field kind must be radio, checkbox, text, or textarea.")
			}
		}
	}
	return nil
}

func validChosen(choices []Choice, chosen []string) bool {
	has := func(label string) bool {
		return slices.ContainsFunc(choices, func(c Choice) bool { return c.Label == label })
	}
	for i, label := range chosen {
		if !has(label) || slices.Contains(chosen[:i], label) {
			return false
		}
	}
	return true
}

// takes tells whether an answer fits the question: it has one thing, and that can be
// chosen or set there.
func (q OwnerQuestion) takes(a OwnerAnswer) bool {
	hasChosen, hasWords, hasSet, hasFields := len(a.Chosen) > 0, a.Words != "", a.Set != "", len(a.Fields) > 0
	// Checkbox choices with other: true can send both chosen labels and an inline Other value in Words.
	otherWithChosen := hasChosen && hasWords && q.Several && q.Other && len(q.Choices) > 0
	given := 0
	for _, is := range []bool{hasChosen, hasWords && !otherWithChosen, hasSet, hasFields, a.Decide} {
		if is {
			given++
		}
	}
	if given != 1 {
		return false
	}
	switch {
	case a.Decide:
		return true
	case hasSet:
		return q.View != ""
	case hasChosen:
		return len(q.Choices) > 0 && validChosen(q.Choices, a.Chosen) && (len(a.Chosen) < 2 || q.Several)
	case hasWords:
		return true
	case hasFields:
		if len(q.Fields) == 0 {
			return false
		}
		byID := make(map[string]QuestionField, len(q.Fields))
		for _, f := range q.Fields {
			byID[f.ID] = f
		}
		for id := range a.Fields {
			if _, ok := byID[id]; !ok {
				return false
			}
		}
		anyFilled := false
		for _, f := range q.Fields {
			fa := a.Fields[f.ID]
			if len(fa.Value) > fieldAnswerCap {
				return false
			}
			filled := len(fa.Chosen) > 0 || fa.Value != ""
			if filled {
				anyFilled = true
			} else if !f.Optional {
				return false
			} else {
				continue
			}
			switch f.Kind {
			case QuestionFieldText, QuestionFieldTextarea:
				if len(fa.Chosen) > 0 {
					return false
				}
			case QuestionFieldRadio:
				if fa.Value != "" {
					if !f.Other || len(fa.Chosen) > 0 {
						return false
					}
				} else if len(fa.Chosen) != 1 || !validChosen(f.Choices, fa.Chosen) {
					return false
				}
			case QuestionFieldCheckbox:
				if fa.Value != "" && !f.Other {
					return false
				}
				if !validChosen(f.Choices, fa.Chosen) {
					return false
				}
			default:
				return false
			}
		}
		return anyFilled
	}
	return false
}

// fields are what the model gets.
func (a OwnerAnswer) fields() tools.Fields {
	switch {
	case a.Decide:
		return tools.Fields{"decide": "The owner leaves this to you. Say in your answer what you took."}
	case len(a.Fields) > 0:
		out := map[string]any{}
		for id, fa := range a.Fields {
			switch {
			case len(fa.Chosen) > 0 && fa.Value != "":
				out[id] = append(slices.Clone(fa.Chosen), fa.Value)
			case len(fa.Chosen) == 1:
				out[id] = fa.Chosen[0]
			case len(fa.Chosen) > 1:
				out[id] = fa.Chosen
			case fa.Value != "":
				out[id] = fa.Value
			}
		}
		return tools.Fields{"fields": out}
	case len(a.Chosen) > 0 && a.Words != "":
		return tools.Fields{"chosen": append(slices.Clone(a.Chosen), a.Words)}
	case a.Words != "":
		return tools.Fields{"words": a.Words}
	case a.Set != "":
		return tools.Fields{"set": a.Set}
	}
	return tools.Fields{"chosen": a.Chosen}
}

func formatFieldValue(raw any) string {
	switch v := raw.(type) {
	case string:
		return v
	case []any:
		parts := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok && s != "" {
				parts = append(parts, s)
			}
		}
		return strings.Join(parts, ", ")
	}
	return ""
}

// questionOf is an answered question for the list of what the assistant did. It shows
// above the answer.
func questionOf(arguments string, r result) Activity {
	var q OwnerQuestion
	var a struct {
		Chosen             []string
		Words, Set, Decide string
		Fields             map[string]any
	}
	_ = json.Unmarshal([]byte(arguments), &q)
	_ = json.Unmarshal([]byte(r.Content), &a, json.MatchCaseInsensitiveNames(true))
	one := Activity{Kind: ActivityKindQuestion, Text: askOwner.Did, Query: q.Text, Waited: r.Waited}
	switch {
	case a.Decide != "":
		one.Note = "You decide"
	case len(a.Fields) > 0:
		parts := make([]string, 0, len(a.Fields))
		seen := map[string]bool{}
		for _, f := range q.Fields {
			if v := formatFieldValue(a.Fields[f.ID]); v != "" {
				seen[f.ID] = true
				if len(q.Fields) == 1 {
					parts = append(parts, v)
				} else {
					parts = append(parts, f.Label+": "+v)
				}
			}
		}
		for id, raw := range a.Fields {
			if seen[id] {
				continue
			}
			if v := formatFieldValue(raw); v != "" {
				parts = append(parts, id+": "+v)
			}
		}
		one.Note = strings.Join(parts, " · ")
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
	for id, fa := range answer.Fields {
		fa.Value = strings.TrimSpace(fa.Value)
		answer.Fields[id] = fa
	}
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
