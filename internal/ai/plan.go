package ai

import (
	"encoding/json/v2"
	"slices"
	"strings"

	"folio/internal/tools"
)

// The plan of long work shows in the chat while the assistant works, so that the owner
// can follow it, and stays in the list of what it did. Models know this tool, with these
// names, from coding agents.

const (
	maxSteps  = 12
	stepBytes = 300
)

var updatePlan = tools.DefineWith(tools.Tool{
	Name: "update_plan",
	Description: "Show the owner the steps of long work, so that they can follow it, also when they come back later. " +
		"Use it for work in several stages, such as research in many papers or changes in many notes, and never for what a few calls settle. " +
		"Give 3 to 7 short steps, each with a result, and exactly one of them in_progress. When one is done or the plan changes, send all steps again beside your next calls, never alone. " +
		"Your answer completes the step in progress, so don't update the plan only for that.",
	Activity: "Planning…", Did: "Plan",
}, tools.SchemaOf(`{"type":"object","additionalProperties":false,"required":["plan"],"properties":{
  "plan":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["step","status"],"properties":{
    "step":{"type":"string"},
    "status":{"type":"string","enum":["pending","in_progress","completed"]}
  }}}
}}`), func(_ *tools.Call, in planned) (tools.Fields, error) {
	if len(in.Plan) == 0 || len(in.Plan) > maxSteps {
		return nil, problem("invalid_arguments", "Give 3 to 7 steps.")
	}
	for _, one := range in.Plan {
		if strings.TrimSpace(one.Text) == "" || len(one.Text) > stepBytes {
			return nil, problem("invalid_arguments", "Each step needs a few words.")
		}
	}
	return tools.Fields{"shown": true}, nil
})

type planned struct {
	Plan []PlanStep `json:"plan"`
}

// planOf is the plan of a call, for the list of what the assistant did.
func planOf(arguments string) Activity {
	var in planned
	_ = json.Unmarshal([]byte(arguments), &in)
	return Activity{Kind: ActivityKindPlan, Text: updatePlan.Did, Steps: in.Plan}
}

// showPlan puts the plan before everything else that the assistant did, in the place of
// the one before.
func (w *work) showPlan(plan Activity) {
	w.activity = slices.DeleteFunc(w.activity, func(one Activity) bool { return one.Kind == ActivityKindPlan })
	w.activity = slices.Insert(w.activity, 0, plan)
	if w.send != nil {
		w.send(RunEvent{Did: &plan})
	}
}

// openStep is the first step of the plan that is left after an answer now, which completes
// the one in progress. The plan can come beside the call, before or after it.
func (w *work) openStep(calls []toolCall) string {
	var steps []PlanStep
	if len(w.activity) > 0 && w.activity[0].Kind == ActivityKindPlan {
		steps = w.activity[0].Steps
	}
	for _, call := range calls {
		if call.Function.Name == updatePlan.Name {
			if plan := planOf(call.Function.Arguments); len(plan.Steps) > 0 {
				steps = plan.Steps
			}
		}
	}
	for _, one := range steps {
		if one.Status == StepStatusOpen {
			return one.Text
		}
	}
	return ""
}

// goesWith lets the work go on when the answer came along with a change, but the plan has
// more to do, which is often the report that the owner asked for, or when the owner was
// asked something in the same step.
func (w *work) goesWith(calls []toolCall, r result) result {
	if r.Reply == "" || r.Failed {
		return r
	}
	if asksOwner(calls) {
		r.Reply = ""
		r.Content = withField(r.Content, "answered", "The change is made, but your finalReply was not sent, because you had not seen the owner's answer to your question. Does the change fit it? Then answer.")
		return r
	}
	if step := w.openStep(calls); step != "" {
		r.Reply = ""
		r.Content = withField(r.Content, "openStep", map[string]string{
			"step":    step,
			"message": "The change is made, but your finalReply was not sent, because this step of your plan is open. Do it, or take it out of the plan. Then answer.",
		})
	}
	return r
}

// answeredPlan completes the step that ended with the answer.
func (w *work) answeredPlan() {
	if len(w.activity) == 0 || w.activity[0].Kind != ActivityKindPlan {
		return
	}
	steps := slices.Clone(w.activity[0].Steps)
	for i := range steps {
		if steps[i].Status == StepStatusNow {
			steps[i].Status = StepStatusDone
		}
	}
	w.activity[0].Steps = steps
}
