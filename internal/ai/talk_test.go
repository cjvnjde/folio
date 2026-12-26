package ai

import (
	"net/http"
	"strings"
	"testing"
)

// add sends an addition to a run.
func add(t *testing.T, mux http.Handler, run, id, prompt string, status int) {
	t.Helper()
	call(t, mux, "POST", "/api/ai/runs/"+run+"/messages", Addition{ID: id, Prompt: prompt}, status)
}

func TestTheOwnerAddsToAMessage(t *testing.T) {
	// The provider tells what it was asked, and waits to hear what to answer.
	asked, answers := make(chan string), make(chan func(http.ResponseWriter), 1)
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		var said []string
		for _, m := range in.Messages[2:] {
			said = append(said, m.Role+" "+m.Content)
		}
		select {
		case asked <- strings.Join(said, "\n"):
		case <-r.Context().Done():
			return
		}
		select {
		case answer := <-answers:
			answer(w)
		case <-r.Context().Done():
		}
	})
	says := func(text string) { answers <- func(w http.ResponseWriter) { sendChunks(w, text) } }
	expect := func(want string) {
		t.Helper()
		if got := <-asked; got != want {
			t.Fatalf("asked with:\n%s\nwanted:\n%s", got, want)
		}
	}
	call(t, mux, "POST", "/api/ai/runs", snapshot("a", "one two"), 200)
	expect("")
	add(t, mux, "a", "1", " And a table. ", 200)
	add(t, mux, "a", "1", "And a table.", 200) // The answer to the first try got lost.
	add(t, mux, "a", "2", " ", 400)
	answers <- func(w http.ResponseWriter) {
		sendTool(w, "c", "create_note", `{"path":"New.md","text":"made","finalReply":"Made it."}`)
	}
	made := <-asked
	if !strings.HasPrefix(made, "assistant \ntool ") || !strings.HasSuffix(made, "\nassistant Made it.\nuser {\"instruction\":\"And a table.\"}") {
		t.Fatal(made)
	}

	// An answer without a change isn't the last one either. And all of it is there
	// after a restart, in the same order.
	add(t, mux, "a", "3", "In color.", 200)
	says("Here is a table.")
	want := made + "\nassistant Here is a table.\nuser {\"instruction\":\"In color.\"}"
	expect(want)
	add(t, mux, "a", "4", "And short.", 200)
	const prompt = "Explain\n\nAnd a table.\n\nIn color.\n\nAnd short."
	if list := runs(t, mux); len(list) != 1 || list[0].Prompt != prompt {
		t.Fatalf("%+v", list)
	}
	next, fresh := restarted(t, s, store)
	expect(want + "\nuser {\"instruction\":\"And short.\"}")
	says("Done.")
	if final := followed(t, fresh, "a"); final.Reply != "Made it.\n\nHere is a table.\n\nDone." || len(final.Actions) != 1 {
		t.Fatalf("%+v", final)
	}
	if events := string(call(t, fresh, "GET", "/api/ai/runs/a/events", nil, 200)); !strings.Contains(events, `"added":["1","3","4"]`) {
		t.Fatal(events)
	}
	add(t, fresh, "a", "5", "Too late.", 409)
	add(t, fresh, "gone", "5", "Too late.", 409)
	chats, err := next.conversations(t.Context(), "main", "", -1, 0)
	if err != nil || len(chats) != 1 || chats[0].Messages[0].Text != prompt {
		t.Fatalf("%+v %v", chats, err)
	}
	var left int
	if err := next.db.QueryRow(`SELECT count(*) FROM ai_added`).Scan(&left); err != nil || left != 0 {
		t.Fatal(left, err)
	}
	// A later message knows what was said when.
	q := snapshot("b", "one two")
	q.ConversationID = "a"
	call(t, fresh, "POST", "/api/ai/runs", q, 200)
	if got := <-asked; !strings.Contains(got, "assistant Here is a table.\nuser {\"instruction\":\"In color.\"}\nuser {\"instruction\":\"And short.\"}\nassistant ") {
		t.Fatal(got)
	}
	says("Fine.")
	followed(t, fresh, "b")
}

// The answer to the first try got lost, and the run is over by the second.
func TestAnAdditionThatIsSentAgain(t *testing.T) {
	release, waiting := make(chan struct{}), make(chan struct{})
	calls := 0
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if calls++; calls == 1 {
			close(waiting)
			<-release
		}
		sendChunks(w, "Answer.")
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("a", "one two"), 200)
	<-waiting
	add(t, mux, "a", "1", "And a table.", 200)
	close(release)
	followed(t, mux, "a")
	add(t, mux, "a", "1", "And a table.", 200)
	add(t, mux, "a", "2", "And a chart.", 409)
}
