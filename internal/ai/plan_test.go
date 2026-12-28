package ai

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestThePlanOfLongWork(t *testing.T) {
	s, store, mux := fixture(t, script(t,
		`search {"query":"two"}`,
		`update_plan {"plan":[{"step":"Find films","status":"in_progress"},{"step":"Compare","status":"pending"},{"step":"Write","status":"pending"}]}`,
		failing(`update_plan {"plan":[]}`),
		`update_plan {"plan":[{"step":"Find films","status":"completed"},{"step":"Compare them","status":"in_progress"},{"step":"Write","status":"pending"}]}`,
		`read {"id":"main"}`,
	))
	_, final := runEvents(t, mux, snapshot("a", "one two"))
	want := []Activity{
		// The answer completes the step that it ends. What was never done stays open.
		{Kind: ActivityKindPlan, Text: "Plan", Steps: []PlanStep{{"Find films", StepStatusDone}, {"Compare them", StepStatusDone}, {"Write", StepStatusOpen}}},
		{Kind: ActivityKindSearch, Text: "Searched for", Query: "two", Note: "1 result"},
		{Kind: ActivityKindRead, Text: "Read", Path: "Main.md"},
	}
	if !reflect.DeepEqual(final.Activity, want) {
		t.Errorf("%+v", final.Activity)
	}
	events := string(call(t, mux, "GET", "/api/ai/runs/a/events", nil, 200))
	if n := strings.Count(events, `"steps":`); n != 3 || !strings.Contains(events, `{"step":"Compare them","status":"in_progress"}`) {
		t.Errorf("told %d times: %s", n, events)
	}
	restarted(t, s, store)
	if got := messagesOf(t, mux)[1].Activity; !reflect.DeepEqual(got, want) {
		t.Errorf("%+v", got)
	}
}

func TestAnAnswerWithAChangeDoesNotCutThePlanShort(t *testing.T) {
	plan := func(create, report string) string {
		return fmt.Sprintf(`update_plan {"plan":[{"step":"Create","status":%q},{"step":"Report","status":%q}]}`, create, report)
	}
	const first, second = `create_note {"path":"A.md","text":"New","finalReply":"Created."}`, `create_note {"path":"B.md","text":"New","finalReply":"Created."}`
	for name, one := range map[string]struct {
		steps []string
		reply string
	}{
		"a step is left":            {[]string{plan("in_progress", "pending"), first}, "Done."},
		"the change is the last":    {[]string{plan("completed", "in_progress"), first}, "Created."},
		"everything was done":       {[]string{plan("completed", "completed"), first}, "Created."},
		"without a plan":            {[]string{first}, "Created."},
		"it goes on after a change": {[]string{plan("in_progress", "pending"), first, plan("completed", "in_progress"), second}, "Created."},
	} {
		t.Run(name, func(t *testing.T) {
			_, _, mux := fixture(t, script(t, one.steps...))
			if _, done := runEvents(t, mux, snapshot("a", "one two")); done.Error != "" || done.Reply != one.reply {
				t.Errorf("%+v", done)
			}
		})
	}
}

func TestOnlyAChatHasAPlanAndQuestions(t *testing.T) {
	s, _, _ := fixture(t, nil)
	has := func(w *work) bool {
		_, plans := w.tool(updatePlan.Name)
		_, asks := w.tool(askOwner.Name)
		if plans != asks {
			t.Error("it has only one of them")
		}
		return plans
	}
	chat := prepared(t, s, snapshot("a", "one two"))
	comment, helper, scheduled := *chat, *chat, *chat
	comment.ThreadID, helper.role, scheduled.target = "thread", ModelRoleCheap, &target{}
	if !has(chat) || has(&comment) || has(&helper) || has(&scheduled) {
		t.Error("they are where nobody sees them, or missing in the chat")
	}
}
