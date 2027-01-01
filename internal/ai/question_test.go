package ai

import (
	"encoding/json/v2"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

const colorQuestion = `ask_owner {"question":"Which color?","choices":[{"label":"Blue","view":"![](blue.png)"},{"label":"Red","description":"Like before"}]}`

// asked waits until a run asks the owner something.
func asked(t *testing.T, s *Service, run string) *OwnerQuestion {
	t.Helper()
	var q *OwnerQuestion
	eventually(t, "a question", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		if r := s.runs[run]; r != nil {
			q = r.asked
		}
		return q != nil
	})
	return q
}

// saying gives the last message of a request, which is the result of a call.
func saying(seen *[]string, next func(http.ResponseWriter, *http.Request, providerInput)) func(http.ResponseWriter, *http.Request, providerInput) {
	return func(w http.ResponseWriter, r *http.Request, in providerInput) {
		*seen = append(*seen, in.Messages[len(in.Messages)-1].Content)
		next(w, r, in)
	}
}

func TestTheOwnerChooses(t *testing.T) {
	var seen []string
	s, store, mux := fixture(t, saying(&seen, script(t, colorQuestion)))
	call(t, mux, "POST", "/api/ai/runs", snapshot("a", "one two"), 200)
	q := asked(t, s, "a")
	if want := []Choice{{Label: "Blue", View: "![](blue.png)"}, {Label: "Red", Description: "Like before"}}; q.Text != "Which color?" || !reflect.DeepEqual(q.Choices, want) {
		t.Fatalf("%+v", q)
	}
	const path = "/api/ai/runs/a/questions/"
	call(t, mux, "PUT", path+"other", OwnerAnswer{Chosen: []string{"Red"}}, 404)
	call(t, mux, "PUT", path+q.ID, OwnerAnswer{Chosen: []string{"Green"}}, 400)
	call(t, mux, "PUT", path+q.ID, OwnerAnswer{Words: "  "}, 400)
	call(t, mux, "PUT", path+q.ID, OwnerAnswer{Chosen: []string{"Red"}}, 200)
	final := followed(t, mux, "a")
	call(t, mux, "PUT", path+q.ID, OwnerAnswer{Chosen: []string{"Blue"}}, 404)
	want := []Activity{{Kind: ActivityKindQuestion, Text: "Asked", Query: "Which color?", Note: "Red"}}
	if final.Reply != "Done." || !reflect.DeepEqual(final.Activity, want) {
		t.Errorf("%+v", final)
	}
	if len(seen) != 2 || seen[1] != `{"chosen":["Red"]}` {
		t.Error(seen)
	}
	// Whoever comes later sees only what became of it.
	events := string(call(t, mux, "GET", "/api/ai/runs/a/events", nil, 200))
	if strings.Contains(events, `"choices"`) || !strings.Contains(events, `"note":"Red"`) {
		t.Error(events)
	}
	restarted(t, s, store)
	if got := messagesOf(t, mux)[1].Activity; !reflect.DeepEqual(got, want) {
		t.Errorf("%+v", got)
	}
}

func TestWhatTheModelAndTheOwnerReadOfAnAnswer(t *testing.T) {
	for _, one := range []struct {
		answer     OwnerAnswer
		model, own string
	}{
		{OwnerAnswer{Chosen: []string{"A", "B"}}, `{"chosen":["A","B"]}`, "A, B"},
		{OwnerAnswer{Words: "Green, like “grass”"}, `{"words":"Green, like “grass”"}`, "Green, like “grass”"},
		{OwnerAnswer{Set: "3 nights"}, `{"set":"3 nights"}`, "3 nights"},
		{OwnerAnswer{Decide: true}, `{"decide":"The owner leaves this to you. Say in your answer what you took."}`, "You decide"},
	} {
		content, err := json.Marshal(one.answer.fields())
		if err != nil || string(content) != one.model {
			t.Error(string(content), err)
		}
		// The result can have a remark, too.
		r := result{Content: withField(string(content), "lastStep", "Answer now."), Waited: 9}
		if got := questionOf(`{"question":"What?"}`, r); got.Note != one.own || got.Query != "What?" || got.Waited != 9 {
			t.Errorf("%+v", got)
		}
	}
}

func TestAQuestionWaitsAsLongAsItTakes(t *testing.T) {
	var seen []string
	s, store, mux := fixture(t, saying(&seen, script(t, colorQuestion)))
	call(t, mux, "POST", "/api/ai/runs", snapshot("a", "one two"), 200)
	first := asked(t, s, "a").ID
	var since time.Time
	for range maxAttempts + 2 {
		s, _ = restarted(t, s, store)
		if q := asked(t, s, "a"); q.ID == first || q.Text != "Which color?" {
			t.Fatalf("%+v", q)
		}
		step := stepOf(t, s)
		if len(step.Calls) != 1 || step.Calls[0].Asked.IsZero() || !since.IsZero() && !since.Equal(step.Calls[0].Asked) {
			t.Fatalf("it forgot since when it waits: %+v", step)
		}
		since = step.Calls[0].Asked
	}
	// The time that the owner took is not work.
	data, _ := json.Marshal(logged{Answer: stepOf(t, s).Answer, Calls: []result{{Asked: since.Add(-time.Hour)}}})
	if _, err := s.db.Exec(`UPDATE ai_steps SET step=?`, string(data)); err != nil {
		t.Fatal(err)
	}
	s, mux = restarted(t, s, store)
	call(t, mux, "PUT", "/api/ai/runs/a/questions/"+asked(t, s, "a").ID, OwnerAnswer{Decide: true}, 200)
	final := followed(t, mux, "a")
	if final.Reply != "Done." || len(final.Activity) != 1 || final.Activity[0].Waited < 3600 || final.Activity[0].Waited > 3700 {
		t.Fatalf("%+v", final)
	}
	if len(seen) != 2 {
		t.Error("the model was asked again", seen)
	}
}

// stepOf is the only step that is saved.
func stepOf(t *testing.T, s *Service) (step logged) {
	t.Helper()
	var data string
	if err := s.db.QueryRow(`SELECT step FROM ai_steps`).Scan(&data); err != nil {
		t.Fatal(err)
	}
	decode(t, []byte(data), &step)
	return step
}

func TestAnAnsweredQuestionIsNotAskedAgain(t *testing.T) {
	turn := 0
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if turn++; turn == 2 {
			close(waiting)
			<-r.Context().Done()
			return
		}
		script(t, colorQuestion)(w, r, in)
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("a", "one two"), 200)
	call(t, mux, "PUT", "/api/ai/runs/a/questions/"+asked(t, s, "a").ID, OwnerAnswer{Words: "Green"}, 200)
	<-waiting
	_, mux = restarted(t, s, store)
	if final := followed(t, mux, "a"); final.Reply != "Done." || len(final.Activity) != 1 || final.Activity[0].Note != "Green" {
		t.Fatalf("%+v", final)
	}
}

func TestARunThatWaitsForTheOwner(t *testing.T) {
	s, _, mux := fixture(t, script(t, colorQuestion))
	sent := noticed(s)
	call(t, mux, "POST", "/api/ai/runs", snapshot("a", "one two"), 200)
	q := asked(t, s, "a")
	if n := heard(t, sent); n.Title != "Main" || n.Text != "Which color?" || n.Path != "/n/main#chat-a" || n.Lasts != keptNotices {
		t.Errorf("%+v", n)
	}
	asks := func() bool {
		var list ChatList
		decode(t, call(t, mux, "GET", "/api/ai/chats", nil, 200), &list)
		if len(list.Chats) != 1 {
			t.Fatalf("%+v", list)
		}
		return list.Chats[0].Asks
	}
	if !asks() {
		t.Error("the list of chats doesn't say that it waits")
	}
	// It takes the place of no other work.
	s.mu.Lock()
	for range maxActive - 1 {
		s.active[&run{}] = struct{}{}
	}
	free := s.capacity()
	s.active[&run{}] = struct{}{}
	full := s.capacity()
	for r := range s.active {
		if r.cancel == nil {
			delete(s.active, r)
		}
	}
	s.mu.Unlock()
	if free != nil || full == nil {
		t.Error(free, full)
	}
	call(t, mux, "PUT", "/api/ai/runs/a/questions/"+q.ID, OwnerAnswer{Decide: true}, 200)
	followed(t, mux, "a")
	if asks() {
		t.Error("it waits no longer")
	}
}

func TestManyRunsThatWaitForTheOwnerDoSoAfterARestart(t *testing.T) {
	s, store, mux := fixture(t, script(t, colorQuestion))
	const many = maxActive + 2
	for i := range many {
		id := fmt.Sprint("r", i)
		call(t, mux, "POST", "/api/ai/runs", snapshot(id, "one two"), 200)
		asked(t, s, id)
	}
	s, mux = restarted(t, s, store)
	for i := range many {
		asked(t, s, fmt.Sprint("r", i))
	}
	for _, r := range runs(t, mux) {
		if r.Error != "" {
			t.Error(r.Error)
		}
	}
}

func TestStoppingARunThatWaitsForTheOwner(t *testing.T) {
	s, _, mux := fixture(t, script(t, colorQuestion))
	call(t, mux, "POST", "/api/ai/runs", snapshot("a", "one two"), 200)
	q := asked(t, s, "a")
	call(t, mux, "DELETE", "/api/ai/runs/a", nil, 204)
	eventually(t, "its end", func() bool { return len(runs(t, mux)) == 0 })
	call(t, mux, "PUT", "/api/ai/runs/a/questions/"+q.ID, OwnerAnswer{Decide: true}, 404)
}

// The model wrote its answer before it knew what the owner says.
func TestAnAnswerBesideAQuestionIsNotTheLastOne(t *testing.T) {
	var seen []string
	s, _, mux := fixture(t, saying(&seen, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if len(seen) > 1 {
			sendChunks(w, "Changed, and it fits.")
			return
		}
		_, question, _ := strings.Cut(colorQuestion, " ")
		sendCalls(w, []toolCall{
			toolCallOf("1", askOwner.Name, question),
			toolCallOf("2", "create_note", `{"path":"A.md","text":"New","finalReply":"Created."}`),
		})
	}))
	call(t, mux, "POST", "/api/ai/runs", snapshot("a", "one two"), 200)
	call(t, mux, "PUT", "/api/ai/runs/a/questions/"+asked(t, s, "a").ID, OwnerAnswer{Chosen: []string{"Blue"}}, 200)
	if final := followed(t, mux, "a"); final.Reply != "Changed, and it fits." || len(final.Actions) != 1 {
		t.Errorf("%+v", final)
	}
	if len(seen) != 2 || !strings.Contains(seen[1], `"answered"`) {
		t.Error(seen)
	}
}

func TestQuestionsThatNobodyCanAnswer(t *testing.T) {
	s, _, _ := fixture(t, nil)
	w := prepared(t, s, snapshot("a", "one two"))
	const two = `[{"label":"A"},{"label":"B"}]`
	many := strings.TrimSuffix(strings.Repeat(`{"label":"A"},`, maxChoices+1), ",")
	for _, args := range []string{
		`{"question":" ","choices":` + two + `}`,
		`{"question":"What?"}`,
		`{"question":"What?","choices":` + two + `,"view":"<p>x"}`,
		`{"question":"What?","choices":` + two + `,"fields":[{"id":"a","label":"A","kind":"text"}]}`,
		`{"question":"What?","fields":[{"id":"a","label":"A","kind":"text"}],"view":"<p>x"}`,
		`{"question":"What?","choices":[{"label":"A"}]}`,
		`{"question":"What?","choices":[{"label":"A"},{"label":"A"}]}`,
		`{"question":"What?","choices":[{"label":"A"},{"label":""}]}`,
		`{"question":"What?","choices":[` + many + `]}`,
		`{"question":"What?","view":"<p>x","several":true}`,
		`{"question":"What?","view":"<p>x","other":true}`,
		`{"question":"What?","fields":[{"id":"a","label":"A","kind":"text"}],"several":true}`,
		`{"question":"What?","fields":[{"id":"a","label":"A","kind":"text"}],"other":true}`,
		`{"question":"What?","fields":[{"id":"","label":"A","kind":"text"}]}`,
		`{"question":"What?","fields":[{"id":"a","label":"","kind":"text"}]}`,
		`{"question":"What?","fields":[{"id":"a","label":"A","kind":"text"},{"id":"a","label":"B","kind":"text"}]}`,
		`{"question":"What?","fields":[{"id":"a","label":"A","kind":"select"}]}`,
		`{"question":"What?","fields":[{"id":"a","label":"A","kind":"radio","choices":[{"label":"Only"}]}]}`,
		`{"question":"What?","fields":[{"id":"a","label":"A","kind":"radio","choices":` + two + `,"value":"A"}]}`,
		`{"question":"What?","fields":[{"id":"a","label":"A","kind":"text","choices":` + two + `}]}`,
		`{"question":"What?","fields":[{"id":"a","label":"A","kind":"text","other":true}]}`,
		fmt.Sprintf(`{"question":"What?","choices":[{"label":"A"},{"label":"B","view":%q}]}`, strings.Repeat("x", choiceViewBytes+1)),
		`{"question":"What?","id":"x","choices":` + two + `}`,
	} {
		if got := use(t, w, askOwner.Name, args); !strings.Contains(got, "invalid_arguments") {
			t.Error(args[:min(len(args), 90)], got)
		}
	}
	// Without a chat there is nobody to ask.
	if got := use(t, w, askOwner.Name, `{"question":"What?","choices":`+two+`}`); !strings.Contains(got, "no_owner") {
		t.Error(got)
	}
}

func TestWhatFitsAQuestion(t *testing.T) {
	one := OwnerQuestion{Text: "What?", Choices: []Choice{{Label: "A"}, {Label: "B"}}}
	several, view := one, OwnerQuestion{Text: "What?", View: "<p>x"}
	several.Several = true
	severalOther := several
	severalOther.Other = true
	form := OwnerQuestion{
		Text: "Setup?",
		Fields: []QuestionField{
			{ID: "sections", Label: "Sections", Kind: QuestionFieldCheckbox, Choices: []Choice{{Label: "Summary"}, {Label: "Links"}}, Other: true},
			{ID: "style", Label: "Style", Kind: QuestionFieldRadio, Choices: []Choice{{Label: "Compact"}, {Label: "Table"}}, Other: true},
			{ID: "title", Label: "Title", Kind: QuestionFieldText},
			{ID: "notes", Label: "Notes", Kind: QuestionFieldTextarea, Optional: true},
		},
	}
	for i, c := range []struct {
		q    OwnerQuestion
		a    OwnerAnswer
		fits bool
	}{
		{one, OwnerAnswer{Chosen: []string{"A"}}, true},
		{one, OwnerAnswer{Chosen: []string{"A", "B"}}, false},
		{several, OwnerAnswer{Chosen: []string{"A", "B"}}, true},
		{several, OwnerAnswer{Chosen: []string{"A", "A"}}, false},
		{one, OwnerAnswer{Chosen: []string{"A"}, Words: "or not"}, false},
		{severalOther, OwnerAnswer{Chosen: []string{"A"}, Words: "Custom"}, true},
		{one, OwnerAnswer{Words: "C"}, true},
		{one, OwnerAnswer{Set: "C"}, false},
		{view, OwnerAnswer{Set: "3 nights"}, true},
		{view, OwnerAnswer{Decide: true}, true},
		{view, OwnerAnswer{}, false},
		{one, OwnerAnswer{Fields: map[string]FieldAnswer{"a": {Value: "x"}}}, false},
		{form, OwnerAnswer{Fields: map[string]FieldAnswer{
			"sections": {Chosen: []string{"Summary"}, Value: "Quotes"},
			"style":    {Chosen: []string{"Table"}},
			"title":    {Value: "Weekly"},
		}}, true},
		{form, OwnerAnswer{Fields: map[string]FieldAnswer{
			"sections": {Chosen: []string{"Summary"}},
			"style":    {Value: "Cards"},
			"title":    {Value: "Weekly"},
			"notes":    {Value: "Keep it brief"},
		}}, true},
		// Missing required title.
		{form, OwnerAnswer{Fields: map[string]FieldAnswer{
			"sections": {Chosen: []string{"Summary"}},
			"style":    {Chosen: []string{"Table"}},
		}}, false},
		// Radio can't have both chosen and other value.
		{form, OwnerAnswer{Fields: map[string]FieldAnswer{
			"sections": {Chosen: []string{"Summary"}},
			"style":    {Chosen: []string{"Table"}, Value: "Cards"},
			"title":    {Value: "Weekly"},
		}}, false},
		// Unknown field id.
		{form, OwnerAnswer{Fields: map[string]FieldAnswer{
			"sections": {Chosen: []string{"Summary"}},
			"style":    {Chosen: []string{"Table"}},
			"title":    {Value: "Weekly"},
			"extra":    {Value: "nope"},
		}}, false},
		{form, OwnerAnswer{Decide: true}, true},
		{form, OwnerAnswer{Words: "Do it your way"}, true},
	} {
		if c.q.takes(c.a) != c.fits {
			t.Errorf("case %d: got %v, want %v", i, !c.fits, c.fits)
		}
	}
}

func TestStructuredFormQuestion(t *testing.T) {
	const formQuestion = `ask_owner {"question":"How should I set up the digest?","fields":[{"id":"sections","label":"Sections","kind":"checkbox","choices":[{"label":"Takeaways"},{"label":"Links"}]},{"id":"style","label":"Style","kind":"radio","other":true,"choices":[{"label":"Compact"},{"label":"Table"}]},{"id":"title","label":"Title","kind":"text","placeholder":"Weekly Digest"},{"id":"notes","label":"Notes","kind":"textarea","optional":true}]}`
	var seen []string
	s, _, mux := fixture(t, saying(&seen, script(t, formQuestion)))
	call(t, mux, "POST", "/api/ai/runs", snapshot("f", "one two"), 200)
	q := asked(t, s, "f")
	if len(q.Fields) != 4 || q.Fields[0].Kind != QuestionFieldCheckbox || q.Fields[2].Kind != QuestionFieldText {
		t.Fatalf("%+v", q)
	}
	const path = "/api/ai/runs/f/questions/"
	// Whitespace-only required field is rejected after trimming.
	call(t, mux, "PUT", path+q.ID, OwnerAnswer{Fields: map[string]FieldAnswer{
		"sections": {Chosen: []string{"Takeaways"}},
		"style":    {Chosen: []string{"Table"}},
		"title":    {Value: "   "},
	}}, 400)
	call(t, mux, "PUT", path+q.ID, OwnerAnswer{Fields: map[string]FieldAnswer{
		"sections": {Chosen: []string{"Takeaways", "Links"}},
		"style":    {Value: "  Grid  "},
		"title":    {Value: "  Weekly Digest  "},
	}}, 200)
	final := followed(t, mux, "f")
	want := []Activity{{
		Kind:  ActivityKindQuestion,
		Text:  "Asked",
		Query: "How should I set up the digest?",
		Note:  "Sections: Takeaways, Links · Style: Grid · Title: Weekly Digest",
	}}
	if final.Reply != "Done." || !reflect.DeepEqual(final.Activity, want) {
		t.Errorf("%+v", final)
	}
	if len(seen) != 2 || !strings.Contains(seen[1], `"title":"Weekly Digest"`) || !strings.Contains(seen[1], `"style":"Grid"`) {
		t.Error(seen)
	}
}
