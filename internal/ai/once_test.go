package ai

import (
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"folio/internal/merge"
	"folio/internal/vault"
)

// pageChat is a chat about a note that is long enough to go along only once.
func pageChat(t *testing.T) (*ruleChat, string) {
	t.Helper()
	c := ruled(t)
	text := "# Hikes\n\n"
	for _, name := range strings.Fields("Alps Tatra Harz Eifel Rhön Jura Vosges Sudetes") {
		text += "The way through the " + name + " goes past " + strings.Repeat("a mill, ", 20) + "and ends there.\n\n"
	}
	edit(t, c.store, vault.SourceBrowser, ruledNote, text)
	c.q.BaseRevision = revisionOf(t, c.store, ruledNote)
	c.write(text)
	return c, text
}

func (in providerInput) wantsPage(t *testing.T, when string, want part) {
	t.Helper()
	if in.Editable == nil || !reflect.DeepEqual(*in.Editable, want) {
		t.Errorf("%s: got %+v, want %+v", when, in.Editable, want)
	}
}

func TestAChatHasThePageOnce(t *testing.T) {
	c, text := pageChat(t)
	in, _ := c.ask(t, "1")
	in.wantsPage(t, "the first message", part{Text: &text})
	for _, id := range []string{"2", "3"} {
		in, all := c.ask(t, id)
		in.wantsPage(t, "message "+id, part{Unchanged: true})
		c.once(t, all, "through the Harz")
	}
	last, before := c.seen[2].Messages, c.seen[1].Messages
	if !reflect.DeepEqual(last[:len(before)], before) {
		t.Error("the provider can't use its cache")
	}

	// What the owner writes comes as lines, also when it is not saved yet.
	changed := strings.Replace(text, "through the Harz", "through the Taunus", 1)
	c.write(changed)
	in, _ = c.ask(t, "4")
	if in.Editable == nil || in.Editable.Text != nil || len(in.Editable.Changes) != 1 || in.Editable.Changes[0].Line != 7 {
		t.Fatalf("%+v", in.Editable)
	}
	if got, ok := merge.Patch(text, in.Editable.Changes); !ok || got != changed {
		t.Errorf("%q", got)
	}
	in, _ = c.ask(t, "5")
	in.wantsPage(t, "after the change", part{Unchanged: true})

	// Another text is not told as changes.
	other := strings.Repeat("Something else.\n", 100)
	c.write(other)
	in, _ = c.ask(t, "6")
	in.wantsPage(t, "another text", part{Text: &other})

	// What is selected goes along, and the page around it is known.
	c.q.Passages = []Passage{{ID: 1, From: 0, To: 9, Quote: "Something"}}
	in, _ = c.ask(t, "7")
	quote := "Something"
	in.wantsPage(t, "a selection", part{Text: &quote})
	if in.Whole == nil || !in.Whole.Unchanged {
		t.Errorf("%+v", in.Whole)
	}
	c.q.Passages = nil
	in, _ = c.ask(t, "8")
	in.wantsPage(t, "after a selection", part{Unchanged: true})
}

func TestThePageComesAgainWhenItsCopyIsGone(t *testing.T) {
	c, text := pageChat(t)
	c.ask(t, "1")
	c.ask(t, "2")
	warm := c.warm
	c.warm = 0
	in, all := c.ask(t, "3")
	in.wantsPage(t, "a cold chat", part{Text: &text})
	c.once(t, all, "through the Harz")
	c.warm = warm
	in, _ = c.ask(t, "4")
	in.wantsPage(t, "warm again", part{Unchanged: true})

	if _, err := c.db.Exec(`UPDATE ai_turns SET summary='What was said.' WHERE request_id='4'`); err != nil {
		t.Fatal(err)
	}
	in, all = c.ask(t, "5")
	in.wantsPage(t, "after a summary", part{Text: &text})
	c.once(t, all, "through the Harz")

	// The page of the first message went when the chat was cold, so another version of the
	// second one has it again.
	first := "1"
	c.q.After = &first
	in, all = c.ask(t, "6")
	in.wantsPage(t, "another version", part{Text: &text})
	c.once(t, all, "through the Harz")
}

// The model knows what it wrote itself.
func TestThePageAsTheAssistantLeftItIsKnown(t *testing.T) {
	c, text := pageChat(t)
	c.answer = func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if in.Instruction == "question 1" {
			sendTool(w, "1", "patch_note", `{"id":"Thesis/One.md","finalReply":"Done.","edits":[{"expectedText":"through the Harz","replacement":"through the Taunus"}]}`)
			return
		}
		sendChunks(w, "ok")
	}
	c.ask(t, "1")
	changed := strings.Replace(text, "through the Harz", "through the Taunus", 1)
	c.write(changed)
	in, _ := c.ask(t, "2")
	in.wantsPage(t, "its own change", part{Unchanged: true})
	// The owner undoes it.
	c.write(text)
	in, _ = c.ask(t, "3")
	if in.Editable == nil || len(in.Editable.Changes) != 1 || !strings.Contains(in.Editable.Changes[0].New, "Harz") {
		t.Errorf("an undone change: %+v", in.Editable)
	}
}

func TestAChatHasTheMemoryOnce(t *testing.T) {
	c := ruled(t)
	remember := func(query string, args ...any) {
		t.Helper()
		if _, err := c.db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	check := func(id string, want []known, gone ...string) {
		t.Helper()
		if in, _ := c.ask(t, id); !reflect.DeepEqual(in.Memory, want) || !slices.Equal(in.Forgotten, gone) {
			t.Errorf("message %s: %+v %q", id, in.Memory, in.Forgotten)
		}
	}
	remember(`INSERT INTO ai_memories(id,text,at) VALUES ('dog','Has a dog',1),('car','Has a car',1)`)
	check("1", []known{{ID: "dog", Text: "Has a dog"}, {ID: "car", Text: "Has a car"}})
	check("2", nil)
	remember(`UPDATE ai_memories SET text='Has two dogs' WHERE id='dog'`)
	remember(`DELETE FROM ai_memories WHERE id='car'`)
	check("3", []known{{ID: "dog", Text: "Has two dogs"}}, "car")
	check("4", nil)
	c.warm = 0
	check("5", []known{{ID: "dog", Text: "Has two dogs"}})
}

func TestTheOwnerDoesNotSeeWhatTheModelHasAlready(t *testing.T) {
	c := ruled(t)
	addAsset(t, c.store, "data", "Data.txt", []byte("Some words. "+strings.Repeat("And more of them. ", 100)))
	c.q.Passages = []Passage{{ID: 1, Quote: "Some words", File: "data"}}
	for _, id := range []string{"1", "2"} {
		c.q.ID, c.q.Prompt = id, "What is @quote:1?"
		if _, e := runEvents(t, c.mux, c.q); e.Reply != "ok" {
			t.Errorf("message %s: %q", id, e.Reply)
		}
	}
	if in := c.seen[1]; len(in.ReadOnly) > 0 || !slices.ContainsFunc(in.Omissions, func(o string) bool { return strings.HasSuffix(o, isRepeated) }) {
		t.Errorf("the model got %+v %q", in.ReadOnly, in.Omissions)
	}
}

func TestAChatHasTheServersOnce(t *testing.T) {
	list := []offered{{Name: "Tracker", Tools: "find_issue"}}
	w := &work{offers: list}
	w.sendServers(w.hadBefore().servers)
	if !reflect.DeepEqual(w.in.Servers, list) {
		t.Errorf("the first message: %+v", w.in.Servers)
	}
	first, err := w.prompt()
	if err != nil {
		t.Fatal(err)
	}
	next := &work{offers: list, earlier: []turn{{transcript: []message{first}}}}
	if next.sendServers(next.hadBefore().servers); next.in.Servers != nil {
		t.Errorf("the next message: %+v", next.in.Servers)
	}
	next.offers = []offered{{Name: "Tracker", Open: true}}
	if next.sendServers(next.hadBefore().servers); !reflect.DeepEqual(next.in.Servers, next.offers) {
		t.Errorf("one is open now: %+v", next.in.Servers)
	}
}
