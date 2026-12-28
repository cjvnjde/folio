package ai

import (
	"net/http"
	"strings"
	"testing"

	"folio/internal/vault"
)

func comment(t *testing.T, store *vault.Store, thread vault.Thread) {
	t.Helper()
	thread.DocumentID, thread.Status = "main", "open"
	if _, err := store.Apply(vault.Operation{OpID: "comment-" + thread.ID, DeviceID: "test-" + thread.ID, DeviceSequence: 4, EntityID: "main", Kind: "thread", BaseRevision: 1, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
}

func TestPageCommentsOnDemand(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Model != "other-model" || in.ReasoningEffort == nil || *in.ReasoningEffort != "high" {
			t.Errorf("lost provider settings on tool round: %+v", in)
		}
		if in.Editable == nil || *in.Editable.Text != "one" || strings.Contains(in.Messages[1].Content, "private discussion") {
			t.Error("leaked comment into initial scope or changed selection")
		}
		if in.Instruction == "Continue" {
			if said := in.said(); !strings.Contains(said, "private discussion") || !strings.Contains(said, `"text":"one"`) {
				t.Errorf("the chat lost what the assistant looked up or was asked about: %s", said)
			}
			sendChunks(w, "next turn")
			return
		}
		switch len(in.Messages) {
		case 2:
			sendTool(w, "list", "list_threads", `{"id":"/n/main#comment-passage"}`)
		case 4:
			if in.Messages[2].Role != "assistant" || len(in.Messages[2].ToolCalls) != 1 || in.Messages[3].Role != "tool" || in.Messages[3].ToolCallID != "list" || !strings.Contains(in.Messages[3].Content, "private discussion") {
				t.Errorf("missing thread: %+v", in.Messages)
			}
			sendChunks(w, "found it")
		}
	})
	comment(t, store, vault.Thread{ID: "passage", From: 4, To: 7, Quote: "two", Messages: []vault.Message{{ID: "1", Author: "user", Text: "private discussion"}}})
	q := snapshot("comments", "one two")
	q.Selection = &Selection{From: 0, To: 3, Quote: "one"}
	q.Model, q.ReasoningEffort = "other-model", "high"
	q.Prompt = "Compare this to /n/main#comment-passage"
	if delta, e := runEvents(t, mux, q); delta != "found it" || e.Reply != delta || e.Error != "" || len(e.Edits) != 0 {
		t.Fatalf("bad comment result: %q %+v", delta, e)
	}
	q.ConversationID, q.ID, q.Prompt = q.ID, "next", "Continue"
	if _, e := runEvents(t, mux, q); e.Reply != "next turn" || e.Error != "" {
		t.Fatalf("bad answer: %+v", e)
	}
}

func TestCommentsOfARun(t *testing.T) {
	s, store, _ := fixture(t, nil)
	said := []vault.Message{{ID: "1", Author: "user", Text: "why?"}}
	comment(t, store, vault.Thread{ID: "a", From: 0, To: 3, Quote: "one", Messages: said})
	comment(t, store, vault.Thread{ID: "b", From: 4, To: 7, Quote: "two", Messages: said})
	w := prepared(t, s, snapshot("comments", "Not saved yet. one two"))
	w.learn("comments")
	for _, step := range []struct{ tool, args, want string }{
		{"list_threads", `{"id":"Main.md"}`, `"from":15`},
		{"create_thread", `{"id":"Other.md","quote":"attached","text":"To what?"}`, `"threadId"`},
		{"reply", `{"id":"Main.md","threadId":"a","text":"Because."}`, `"path"`},
		{"resolve", `{"id":"Main.md","threadId":"a"}`, `"path"`},
		{"list_threads", `{"id":"Main.md","threadId":"a"}`, `"status":"resolved"`},
		{"delete_thread", `{"id":"Main.md","threadId":"b"}`, `"path"`},
		{"list_threads", `{"id":"Main.md","threadId":"b"}`, "not_found"},
		// A discussion stays with its passage when the run edits the note.
		{"patch_note", `{"id":"Other.md","edits":[{"expectedText":"not ","replacement":"never "}]}`, `"path"`},
	} {
		if got := use(t, w, step.tool, step.args); !strings.Contains(got, step.want) {
			t.Errorf("%s %s: %s", step.tool, step.args, got)
		}
	}
	const want = `edit Other.md #other not =never ` + `
thread Main.md #main resolved user:why? ai:Because.
delete_thread Main.md #main open user:why?
thread Other.md #other open ai:To what?`
	_, actions := w.proposal()
	if got := summed(actions); got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
	if a := actions[1]; a.Anchored || a.Thread.From != 15 {
		t.Errorf("%+v", a)
	}
	if a := actions[3]; !a.Anchored || a.Thread.From != 6 || a.Thread.Prefix != "never " {
		t.Errorf("%+v", a.Thread)
	}
}

// The answer goes into the discussion, which has to be there still.
func TestACommentKeepsItsOwnPlace(t *testing.T) {
	s, store, _ := fixture(t, nil)
	comment(t, store, vault.Thread{ID: "talk", From: 4, To: 7, Quote: "two", Messages: []vault.Message{{ID: "m", Author: "user", Text: "Tidy up"}}})
	q := snapshot("tidy", "one two")
	q.Prompt, q.ThreadID, q.Selection, q.BaseRevision = "Tidy up", "talk", &Selection{From: 4, To: 7, Quote: "two"}, 2
	w := prepared(t, s, q)
	use(t, w, "guide", `{"topic":"comments"}`)
	for _, step := range []struct{ tool, args, want string }{
		{"trash", `{"id":"Main.md"}`, "own_page"},
		{"delete_thread", `{"id":"Main.md","threadId":"talk"}`, "own_discussion"},
		{"reply", `{"id":"Main.md","threadId":"talk","text":"Done"}`, "own_discussion"},
		{"resolve", `{"id":"Main.md","threadId":"talk"}`, `"Main.md"`},
		{"trash", `{"id":"Other.md"}`, `"Other.md"`},
	} {
		if got := use(t, w, step.tool, step.args); !strings.Contains(got, step.want) {
			t.Errorf("%s %s: %s", step.tool, step.args, got)
		}
	}
}
