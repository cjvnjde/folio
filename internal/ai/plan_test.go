package ai

import (
	"reflect"
	"strings"
	"testing"
)

func TestThePlanOfLongWork(t *testing.T) {
	s, store, mux := fixture(t, script(
		`search {"query":"two"}`,
		`update_plan {"plan":[{"step":"Find films","status":"in_progress"},{"step":"Compare","status":"pending"},{"step":"Write","status":"pending"}]}`,
		`update_plan {"plan":[]}`,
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

func TestOnlyAChatHasAPlan(t *testing.T) {
	s, _, _ := fixture(t, nil)
	has := func(w *work) bool {
		_, ok := w.tool(updatePlan.Name)
		return ok
	}
	chat := prepared(t, s, snapshot("a", "one two"))
	comment, helper := *chat, *chat
	comment.ThreadID, helper.role = "thread", ModelRoleCheap
	if !has(chat) || has(&comment) || has(&helper) {
		t.Error("the plan is where nobody sees it, or missing in the chat")
	}
}
