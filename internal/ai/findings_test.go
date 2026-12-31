package ai

import (
	"encoding/json/v2"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestStructuredHelpersValidateAndRetryOnce(t *testing.T) {
	const trialSchema = `{"type":"object","required":["study_design","sample_size","quote"],"properties":{"study_design":{"type":"string"},"sample_size":{"type":"integer"},"quote":{"type":"string"}}}`
	var retryAttempts atomic.Int32
	var badAttempts atomic.Int32
	var sawStructuredPolicy atomic.Bool

	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		if isHelper(in) {
			if strings.Contains(in.Messages[0].Content, "single valid JSON object") {
				sawStructuredPolicy.Store(true)
			}
			// Check first user message (helper task) for which paper this helper handles.
			firstUser := in.Messages[1].Content
			switch {
			case strings.Contains(firstUser, "Trial1.md"):
				if last.Role == "user" {
					sendTool(w, "1", "read", `{"id":"Trial1.md"}`)
					return
				}
				sendChunks(w, `{"study_design":"RCT","sample_size":120,"quote":"n=120 randomized"}`)
			case strings.Contains(firstUser, "Trial2.md"):
				// Wrapped in a markdown code fence: should be unwrapped and accepted.
				sendChunks(w, "```json\n{\"study_design\":\"Cohort\",\"sample_size\":450,\"quote\":\"450 patients\"}\n```")
			case strings.Contains(firstUser, "Trial3.md"):
				// First attempt has wrong type for sample_size; second attempt (forced tool_choice none) fixes it.
				if retryAttempts.Add(1) == 1 {
					sendChunks(w, `{"study_design":"RCT","sample_size":"eighty","quote":"80 participants"}`)
					return
				}
				if in.Choice != "none" || !strings.Contains(last.Content, "did not match") {
					t.Errorf("expected repair retry with tool_choice=none and validation error, got choice=%q content=%s", in.Choice, last.Content)
				}
				sendChunks(w, `{"study_design":"RCT","sample_size":80,"quote":"80 participants"}`)
			case strings.Contains(firstUser, "Trial4.md"):
				// Fails both initial and single retry -> reported as problem without failing others.
				badAttempts.Add(1)
				sendChunks(w, `not json at all`)
			}
			return
		}
		if last.Role == "user" {
			sendTool(w, "h", "ask_helpers", `{"schema":`+trialSchema+`,"tasks":[`+
				`{"title":"Trial 1","task":"Extract from Trial1.md"},`+
				`{"title":"Trial 2","task":"Extract from Trial2.md"},`+
				`{"title":"Trial 3","task":"Extract from Trial3.md"},`+
				`{"title":"Trial 4","task":"Extract from Trial4.md"}]}`)
			return
		}
		sendChunks(w, last.Content)
	})
	withRoles(s)
	addNotes(t, store, map[string]string{
		"Trial1.md": "RCT with n=120 randomized.",
		"Trial2.md": "Cohort of 450 patients.",
		"Trial3.md": "RCT of 80 participants.",
		"Trial4.md": "Unreadable.",
	})
	_, e := runEvents(t, mux, snapshot("structured", "one two"))
	if e.Error != "" {
		t.Fatalf("%+v", e)
	}
	if !sawStructuredPolicy.Load() {
		t.Error("structured helper did not receive structured output policy")
	}
	if retryAttempts.Load() != 2 || badAttempts.Load() != 2 {
		t.Errorf("expected 2 attempts each for retryable and failing helpers, got %d and %d", retryAttempts.Load(), badAttempts.Load())
	}
	var out struct {
		Reports []struct {
			Task    int            `json:"task"`
			Title   string         `json:"title"`
			Data    map[string]any `json:"data"`
			Problem string         `json:"problem"`
		} `json:"reports"`
	}
	if err := json.Unmarshal([]byte(e.Reply), &out); err != nil {
		t.Fatalf("reply not JSON: %v\n%s", err, e.Reply)
	}
	if len(out.Reports) != 4 {
		t.Fatalf("expected 4 reports, got %+v", out.Reports)
	}
	if out.Reports[0].Title != "Trial 1" || out.Reports[0].Data["sample_size"] != float64(120) {
		t.Errorf("trial 1: %+v", out.Reports[0])
	}
	if out.Reports[1].Title != "Trial 2" || out.Reports[1].Data["study_design"] != "Cohort" {
		t.Errorf("trial 2: %+v", out.Reports[1])
	}
	if out.Reports[2].Title != "Trial 3" || out.Reports[2].Data["sample_size"] != float64(80) {
		t.Errorf("trial 3 after retry: %+v", out.Reports[2])
	}
	if out.Reports[3].Problem == "" || out.Reports[3].Data != nil {
		t.Errorf("trial 4 should fail cleanly: %+v", out.Reports[3])
	}
}

// The model must not look for a record among its findings that is not there.
func TestStructuredHelpersNameRecordsWithoutRoom(t *testing.T) {
	quote := strings.Repeat("q", 12<<10)
	_, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch {
		case isHelper(in):
			sendChunks(w, `{"quote":"`+quote+`"}`)
		case len(in.results()) == 0:
			var tasks []string
			for i := range maxHelpers {
				tasks = append(tasks, fmt.Sprintf(`{"title":"Paper %d","task":"Read paper %d"}`, i+1, i+1))
			}
			sendTool(w, "h", "ask_helpers", `{"schema":{"type":"object","properties":{"quote":{"type":"string"}}},"tasks":[`+strings.Join(tasks, ",")+`]}`)
		default:
			var got struct {
				NotPinned []string `json:"notPinned"`
			}
			if err := json.Unmarshal([]byte(in.results()[0]), &got); err != nil {
				t.Error(err)
			}
			// 64 KiB have room for five of them, whichever came back first.
			sendChunks(w, fmt.Sprint(len(got.NotPinned), " without room"))
		}
	})
	if _, e := runEvents(t, mux, snapshot("room", "one two")); e.Error != "" || e.Reply != "3 without room" {
		t.Errorf("%s %s", e.Error, e.Reply)
	}
}

func TestStructuredHelpersKeepLargeNumbers(t *testing.T) {
	_, schema, err := parseHelperSchema([]byte(`{"type":"object","properties":{"id":{"type":"integer"}}}`))
	if err != nil {
		t.Fatal(err)
	}
	data, err := validateHelperJSON("{\n  \"id\": 9007199254740993\n}", schema)
	if want := `{"id":9007199254740993}`; err != nil || string(data) != want {
		t.Errorf("got %s, %v, want %s", data, err, want)
	}
}

func TestStructuredHelperSchemaValidationRejectsBadSchemas(t *testing.T) {
	s, _, _ := fixture(t, nil)
	w := prepared(t, s, snapshot("bad-schema", "one two"))
	for _, args := range []string{
		`{"schema":{"type":"string"},"tasks":[{"title":"a","task":"x"}]}`,
		`{"schema":{"type":"object","properties":{}},"tasks":[{"title":"a","task":"x"}]}`,
		`{"schema":{"type":"object","properties":{"a":{"$ref":"https://example.org/s"}}},"tasks":[{"title":"a","task":"x"}]}`,
	} {
		got := use(t, w, askHelpers.Name, args)
		if !strings.Contains(got, "invalid_arguments") {
			t.Errorf("expected invalid_arguments for %s, got %s", args, got)
		}
	}
}

func TestHelperPerTaskRoleSelection(t *testing.T) {
	var mu sync.Mutex
	seenModels := map[string]string{}
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		if isHelper(in) {
			mu.Lock()
			seenModels[in.Instruction] = in.Model
			mu.Unlock()
			sendChunks(w, "ok:"+in.Model)
			return
		}
		if last.Role == "user" {
			sendTool(w, "h", "ask_helpers", `{"tasks":[`+
				`{"title":"c","task":"cheap task","role":"cheap"},`+
				`{"title":"d","task":"default task","role":"default"},`+
				`{"title":"v","task":"vision task","role":"vision"}]}`)
			return
		}
		sendChunks(w, "done")
	})
	withRoles(s)
	_, e := runEvents(t, mux, snapshot("roles", "one two"))
	if e.Error != "" || e.Reply != "done" {
		t.Fatalf("%+v", e)
	}
	if seenModels["cheap task"] != "fast" || seenModels["default task"] != "synthetic-model" || seenModels["vision task"] != "synthetic-model" {
		t.Errorf("wrong models selected: %+v", seenModels)
	}
	// Check helperModel directly when the chat model cannot see pictures: vision steps up to advanced.
	w := &work{
		RunRequest: RunRequest{Model: "synthetic-model"},
		unseen:     cannotSee,
		crew:       crew{cheap: ModelChoice{Model: "fast"}, advanced: ModelChoice{Model: "other-model", Effort: "high"}},
	}
	choice, role := helperModel(w, ModelRoleCheap, "vision")
	if choice.Model != "other-model" || role != ModelRoleAdvanced {
		t.Errorf("expected vision fallback to advanced model, got %+v role=%s", choice, role)
	}
}

func TestPinFindingLifecycleAndTopicGating(t *testing.T) {
	s, _, _ := fixture(t, nil)
	w := prepared(t, s, snapshot("pin", "one two"))

	// Without topic research loaded, pin_finding is hidden and returns guide_first.
	if _, ok := w.tool(pinFinding.Name); ok {
		t.Fatal("pin_finding should be gated on topic research")
	}
	if got := use(t, w, pinFinding.Name, `{"key":"k","note":"v"}`); !strings.Contains(got, "guide_first") {
		t.Fatalf("expected guide_first, got %s", got)
	}

	// Load research topic -> pin_finding becomes available.
	w.learn("research")
	if _, ok := w.tool(pinFinding.Name); !ok {
		t.Fatal("pin_finding should be offered after loading topic research")
	}
	if got := use(t, w, pinFinding.Name, `{"key":"Smith 2024","note":"n=200, p=0.01","source":"Papers/smith.pdf","quote":"p = 0.01"}`); !strings.Contains(got, `"pinned":"Smith 2024"`) || !strings.Contains(got, `"count":1`) {
		t.Fatalf("pin failed: %s", got)
	}
	// Update same key replaces in place.
	if got := use(t, w, pinFinding.Name, `{"key":"Smith 2024","note":"n=220, p=0.008","source":"Papers/smith.pdf"}`); !strings.Contains(got, `"count":1`) {
		t.Fatalf("update failed: %s", got)
	}
	// List all findings with empty args.
	if got := use(t, w, pinFinding.Name, `{}`); !strings.Contains(got, "n=220, p=0.008") || strings.Contains(got, "n=200") {
		t.Fatalf("list failed: %s", got)
	}
	// Remove with key alone.
	if got := use(t, w, pinFinding.Name, `{"key":"Smith 2024"}`); !strings.Contains(got, `"removed":"Smith 2024"`) || !strings.Contains(got, `"count":0`) {
		t.Fatalf("remove failed: %s", got)
	}
	// Scratchpad never writes to the vault.
	edits, actions := w.proposal()
	if len(edits) != 0 || len(actions) != 0 {
		t.Errorf("pin_finding unexpectedly mutated vault: %+v %+v", edits, actions)
	}
}

func TestPinnedFindingsSurviveRoomPruning(t *testing.T) {
	long := strings.Repeat("word ", 1000)
	longPinArgs := `{"key":"Trial 1","note":"` + strings.Repeat("fact ", 900) + `"}`
	longStructured := `{"reports":[{"task":1,"title":"Trial 1","data":{"summary":"` + strings.Repeat("extracted ", 200) + `"}}]}`

	w := &work{toolHistory: []message{
		{Role: "assistant", ToolCalls: []toolCall{toolCallOf("c1", "read", `{"id":"A.md"}`)}},
		{Role: "tool", ToolCallID: "c1", Content: long},
		{Role: "assistant", ToolCalls: []toolCall{toolCallOf("c2", "ask_helpers", `{}`)}},
		{Role: "tool", ToolCallID: "c2", Content: long, dear: true},
		{Role: "assistant", ToolCalls: []toolCall{toolCallOf("c3", "ask_helpers", `{"schema":{}}`)}},
		{Role: "tool", ToolCallID: "c3", Content: longStructured, dear: true, pinned: true},
		{Role: "assistant", ToolCalls: []toolCall{toolCallOf("c4", pinFinding.Name, longPinArgs)}},
		{Role: "tool", ToolCallID: "c4", Content: `{"pinned":"Trial 1","count":1}`, pinned: true},
		// Latest step (kept by keptSteps=1)
		{Role: "assistant", ToolCalls: []toolCall{toolCallOf("c5", "read", `{"id":"B.md"}`)}},
		{Role: "tool", ToolCallID: "c5", Content: long},
	}}

	// Pass 0 clears ordinary tool result (c1), keeping prose helper (c2), structured helper (c3), and pin_finding (c4).
	if !w.clear(1e6, 1) {
		t.Fatal("expected pass 0 to clear ordinary result")
	}
	if w.toolHistory[1].Content == long {
		t.Error("ordinary result was not cleared")
	}
	if w.toolHistory[3].Content != long || w.toolHistory[5].Content != longStructured || w.toolHistory[6].ToolCalls[0].Function.Arguments != longPinArgs {
		t.Error("pass 0 cleared dear or pinned messages prematurely")
	}

	// Pass 1 clears unstructured prose helper (c2), STILL keeping structured helper (c3) and pin_finding args (c4).
	if !w.clear(1e6, 1) {
		t.Fatal("expected pass 1 to clear unstructured helper report")
	}
	if w.toolHistory[3].Content == long {
		t.Error("unstructured helper report was not cleared")
	}
	if w.toolHistory[5].Content != longStructured || w.toolHistory[6].ToolCalls[0].Function.Arguments != longPinArgs {
		t.Error("pass 1 cleared pinned findings prematurely")
	}

	// Pass 2 (last resort when nothing else remains) clears pinned so a run cannot deadlock.
	if !w.clear(1e6, 1) {
		t.Fatal("expected pass 2 last-resort clear to succeed")
	}
	if w.toolHistory[5].Content == longStructured {
		t.Error("pass 2 did not clear pinned structured result as last resort")
	}
}

func TestFindingsAndStructuredHelpersSurviveRestart(t *testing.T) {
	const schema = `{"type":"object","required":["n"],"properties":{"n":{"type":"integer"}}}`
	var step atomic.Int32
	hang := make(chan struct{})
	defer close(hang)

	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		if isHelper(in) {
			sendChunks(w, `{"n":42}`)
			return
		}
		switch step.Add(1) {
		case 1:
			// Research topic is auto-loaded because prompt says "literature review".
			sendCalls(w, []toolCall{
				toolCallOf("1", pinFinding.Name, `{"key":"Manual","note":"key fact","source":"A.md"}`),
				toolCallOf("2", askHelpers.Name, `{"schema":`+schema+`,"tasks":[{"title":"Paper 1","task":"extract n"}]}`),
			})
		case 2:
			// Wait for journal save then hang to simulate crash before step 2 completes.
			<-r.Context().Done()
		case 3:
			// After restart, ask pin_finding({}) to prove BOTH manual finding and auto-pinned helper record survived!
			sendTool(w, "3", pinFinding.Name, `{}`)
		default:
			if !strings.Contains(last.Content, `"key":"Manual"`) || !strings.Contains(last.Content, `"key":"Paper 1"`) || !strings.Contains(last.Content, `"n":42`) {
				t.Errorf("findings lost after restart: %s", last.Content)
			}
			sendChunks(w, "All findings intact.")
		}
	})
	withRoles(s)
	q := snapshot("find-restart", "one two")
	q.Prompt = "Do a literature review"
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	for end := time.Now().Add(10 * time.Second); step.Load() < 2; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("never reached step 2")
		}
	}
	_, fresh := restarted(t, s, store)
	final := followed(t, fresh, "find-restart")
	if final.Error != "" || final.Reply != "All findings intact." {
		t.Fatalf("%+v", final)
	}
	// Verify pin_finding does not clutter the owner's activity list.
	if slices.ContainsFunc(final.Activity, func(a Activity) bool { return a.Text == pinFinding.Did && pinFinding.Did != "" }) {
		t.Errorf("unexpected activity: %+v", final.Activity)
	}
}

func TestRecordHelpedPreservesDuplicateTitles(t *testing.T) {
	var pad scratchpad
	pad.recordHelped([]helped{
		{Task: task{Title: "Summary", Text: "first"}, Data: []byte(`{"n":1}`)},
		{Task: task{Title: "Summary", Text: "second"}, Data: []byte(`{"n":2}`)},
		{Task: task{Title: "Summary", Text: "third"}, Data: []byte(`{"n":3}`)},
	})
	if len(pad.findings) != 3 {
		t.Fatalf("duplicate helper titles overwrote each other: %+v", pad.findings)
	}
	if pad.findings[0].Key != "Summary" || pad.findings[1].Key != "Summary (2)" || pad.findings[2].Key != "Summary (3)" {
		t.Fatalf("unexpected deduplicated keys: %+v", pad.findings)
	}
	if string(pad.findings[0].Data) != `{"n":1}` || string(pad.findings[1].Data) != `{"n":2}` || string(pad.findings[2].Data) != `{"n":3}` {
		t.Fatalf("unexpected finding data: %+v", pad.findings)
	}
}
