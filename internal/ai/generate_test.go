package ai

import (
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"folio/internal/vault"
)

func TestInlineProposalAndInvalidScope(t *testing.T) {
	var count atomic.Int32
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		count.Add(1)
		if in.Editable == nil || in.Editable.Text != "two" || len(in.History) == 0 || in.History[0].Text != "earlier comment" || in.Instruction == "Explain" && len(in.History) != 1 {
			t.Errorf("wrong inline scope: %+v", in)
		}
		for _, tool := range in.Tools {
			if tool.Function.Name == "list_comments" || tool.Function.Name == "read_comment" || tool.Function.Name == "update_vault" {
				t.Error("inline thread was offered page-only tools")
			}
		}
		if in.Instruction == "List comments" {
			sendTool(w, "list", "list_comments", `{}`)
			return
		}
		sendTool(w, "edit", "apply_edits", `{"reply":"Reworded","edits":[`, `{"regionId":"part-1","expected":"two","replacement":"three"}]}`)
	})
	thread := vault.Thread{ID: "passage", DocumentID: "main", From: 4, To: 7, Quote: "two", Status: "open", Messages: []vault.Message{{ID: "1", Author: "user", Text: "earlier comment"}, {ID: "2", Author: "user", Text: "Explain"}}}
	if _, err := store.Apply(vault.Operation{OpID: "comment", DeviceID: "test", DeviceSequence: 4, EntityID: "main", Kind: "thread", BaseRevision: 1, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
	q := snapshot("inline", "one two")
	q.ThreadID = "passage"
	call(t, mux, "POST", "/api/ai/runs", q, 400)
	from := 0
	q.Selection = &Selection{From: &from, To: 3, Quote: "one"}
	call(t, mux, "POST", "/api/ai/runs", q, 409)
	from = 4
	q.Selection.To, q.Selection.Quote = 7, "two"
	hash := q.Hash
	q.Hash = "forged"
	call(t, mux, "POST", "/api/ai/runs", q, 409)
	q.Hash = hash
	deltas, e := runEvents(t, mux, q)
	if count.Load() != 1 || deltas != "" || e.Error != "" || len(e.Edits) != 1 || e.Edits[0] != (ProposedEdit{From: 4, To: 7, Expected: "two", Replacement: "three"}) {
		t.Fatalf("wrong proposal: %s %+v", deltas, e)
	}
	if doc, err := store.Read("main"); err != nil || doc.Text != "one two" {
		t.Fatal("proposal modified note")
	}
	q.ID, q.Prompt = "escape", "List comments"
	if _, e := runEvents(t, mux, q); e.Error != errTool.Error() || count.Load() != 2 {
		t.Fatalf("allowed a comment lookup from an inline thread: %+v", e)
	}
	if string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)) != "[]" {
		t.Fatal("inline conversation leaked into page chat")
	}
}

func TestWholePageAtomicFailure(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		// A valid edit must not escape alongside an edit to an unissued region.
		sendTool(w, "edit", "apply_edits", `{"reply":"Updated","edits":[
			{"regionId":"part-1","expected":"First","replacement":"Intro"},
			{"regionId":"part-2","expected":"Last","replacement":"End"}]}`)
	})
	q := snapshot("all", "# First\n"+strings.Repeat("a", 6100)+"\n# Last\n"+strings.Repeat("b", 100))
	q.Prompt = "Change both headings"
	delta, e := runEvents(t, mux, q)
	if e.Error != errPatch.Error() || delta != "" || len(e.Edits) != 0 || e.Reply != "" {
		t.Fatalf("partial results escaped: %+v", e)
	}
}

func TestNothingToChangeIsAReply(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		tool, args, _ := strings.Cut(in.Instruction, " ")
		sendTool(w, "call", tool, args)
	})
	for i, prompt := range []string{
		`apply_edits {"reply":"All good.","edits":[]}`,
		`apply_edits {"reply":"All good.","edits":[{"regionId":"part-1","expected":"one","replacement":"one"}]}`,
		`update_vault {"reply":"All good."}`,
	} {
		q := snapshot(fmt.Sprintf("same-%d", i), "one two")
		q.Prompt = prompt
		if _, e := runEvents(t, mux, q); e.Error != "" || e.Reply != "All good." || len(e.Edits)+len(e.Actions) != 0 {
			t.Errorf("%s: %+v", prompt, e)
		}
	}
	// Without changes there is no outcome to wait for.
	if chats := string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)); strings.Count(chats, "All good.") != 3+3 || strings.Contains(chats, "unconfirmed") {
		t.Error(chats)
	}
}

func TestQuotedEditIsOnlyAnAnswer(t *testing.T) {
	const example = `{"reply":"Example","edits":[{"regionId":"part-1","expected":"one","replacement":"three"}]}`
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		sendChunks(w, example)
	})
	q := snapshot("example", "one two")
	q.Prompt = "Show an example of an edit payload."
	if delta, e := runEvents(t, mux, q); delta != example || e.Reply != example || len(e.Edits) != 0 {
		t.Fatalf("treated reply text as a tool call: %+v", e)
	}
}
