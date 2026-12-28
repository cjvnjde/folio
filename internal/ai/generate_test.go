package ai

import (
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"folio/internal/vault"
)

func TestAComment(t *testing.T) {
	var count atomic.Int32
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		count.Add(1)
		if in.Editable == nil || *in.Editable.Text != "two" || len(in.History) == 0 || in.History[0].Text != "earlier comment" || in.Instruction == "Explain" && len(in.History) != 1 {
			t.Errorf("wrong inline scope: %+v", in)
		}
		for name, want := range map[string]bool{"trash": true, "write_note": true, "reply": true, "search_chats": true, "ask_owner": false, "update_plan": false, "remember": false} {
			if in.offers(name) != want {
				t.Errorf("%s: %v", name, !want)
			}
		}
		if in.Instruction == "Elsewhere" {
			sendCalls(w, []toolCall{toolCallOf("a", "patch_note", `{"id":"Main.md","edits":[{"expectedText":"one","replacement":"1"}]}`),
				toolCallOf("b", "patch_note", `{"id":"Other.md","edits":[{"expectedText":"not","replacement":"now"}],"finalReply":"Changed both"}`)})
			return
		}
		sendTool(w, "edit", "patch_note", `{"id":"Main.md","finalReply":"Reworded","edits":[`, `{"expectedText":"two","replacement":"three"}]}`)
	})
	thread := vault.Thread{ID: "passage", DocumentID: "main", From: 4, To: 7, Quote: "two", Status: "open", Messages: []vault.Message{{ID: "1", Author: "user", Text: "earlier comment"}, {ID: "2", Author: "user", Text: "Explain"}}}
	if _, err := store.Apply(vault.Operation{OpID: "comment", DeviceID: "test", DeviceSequence: 4, EntityID: "main", Kind: "thread", BaseRevision: 1, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
	q := snapshot("inline", "one two")
	q.ThreadID = "passage"
	call(t, mux, "POST", "/api/ai/runs", q, 400)
	q.Selection = &Selection{From: 0, To: 3, Quote: "one"}
	call(t, mux, "POST", "/api/ai/runs", q, 409)
	q.Selection = &Selection{From: 4, To: 7, Quote: "two"}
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
	q.ID, q.Prompt = "elsewhere", "Elsewhere"
	if _, e := runEvents(t, mux, q); e.Reply != "Changed both" || len(e.Edits) != 1 || e.Edits[0] != (ProposedEdit{From: 0, To: 3, Expected: "one", Replacement: "1"}) || len(e.Actions) != 1 || e.Actions[0].Path != "Other.md" {
		t.Fatalf("a comment is kept to its passage: %+v", e)
	}
	if string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)) != "[]" {
		t.Fatal("inline conversation leaked into page chat")
	}
}

func TestEditsOfACallAreMadeTogether(t *testing.T) {
	s, _, _ := fixture(t, nil)
	w := prepared(t, s, snapshot("all", "# First\n# Last\n"))
	got := use(t, w, "patch_note", `{"id":"Main.md","edits":[{"expectedText":"First","replacement":"Intro"},{"expectedText":"Middle","replacement":"End"}]}`)
	if edits, _ := w.proposal(); !strings.Contains(got, `"expectedText":"Middle"`) || len(edits) != 0 {
		t.Fatalf("made a part of them: %s %+v", got, edits)
	}
}

func TestNothingToChangeIsAReply(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		tool, args, _ := strings.Cut(in.Instruction, " ")
		sendTool(w, "call", tool, args)
	})
	for i, prompt := range []string{
		`patch_note {"id":"Main.md","finalReply":"All good.","edits":[{"expectedText":"one","replacement":"one"}]}`,
		`write_note {"id":"Other.md","finalReply":"All good.","text":"not attached"}`,
	} {
		q := snapshot(fmt.Sprintf("same-%d", i), "one two")
		q.Prompt = prompt
		if _, e := runEvents(t, mux, q); e.Error != "" || e.Reply != "All good." || len(e.Edits)+len(e.Actions) != 0 {
			t.Errorf("%s: %+v", prompt, e)
		}
	}
	// Without changes there is no outcome to wait for.
	if chats := string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)); strings.Contains(chats, "unconfirmed") {
		t.Error(chats)
	}
}

func TestQuotedEditIsOnlyAnAnswer(t *testing.T) {
	const example = `{"id":"Main.md","edits":[{"expectedText":"one","replacement":"three"}]}`
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		sendChunks(w, example)
	})
	q := snapshot("example", "one two")
	q.Prompt = "Show an example of an edit payload."
	if delta, e := runEvents(t, mux, q); delta != example || e.Reply != example || len(e.Edits) != 0 {
		t.Fatalf("treated reply text as a tool call: %+v", e)
	}
}
