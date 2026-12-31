package ai

import (
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"folio/internal/vault"
)

// A chat stays beside the page while the owner goes from note to note. So each of its
// messages can be about another one.

// longPage is a text that goes along only once.
func longPage(name string) string {
	return "# " + name + "\n\n" + strings.Repeat("Some words about "+name+". ", 60) + "\n"
}

// about makes the next message one about this note.
func (c *ruleChat) about(t *testing.T, note string) string {
	t.Helper()
	doc := read(t, c.store, note)
	if c.q.PageID = doc.ID; c.q.DocumentID == doc.ID {
		c.q.PageID = ""
	}
	c.q.BaseRevision = doc.Revision
	c.write(doc.Text)
	return doc.Text
}

func TestAMessageIsAboutTheOpenPage(t *testing.T) {
	for name, home := range map[string]string{"a chat of its own": "", "a chat of another note": "main"} {
		t.Run(name, func(t *testing.T) {
			c := ruled(t)
			addNotes(t, c.store, map[string]string{"Porto.md": longPage("Porto"), "Lisbon.md": longPage("Lisbon")})
			c.q = RunRequest{DocumentID: home, ConversationID: "chat", BaseRevision: 1}
			porto := c.about(t, "Porto.md")
			in, _ := c.ask(t, "1")
			in.wantsPage(t, "the first page", part{Text: &porto})
			if in.Document != "Porto.md" || in.Page != "/n/Porto-md" {
				t.Errorf("%q %q", in.Document, in.Page)
			}
			lisbon := c.about(t, "Lisbon.md")
			in, _ = c.ask(t, "2")
			if in.wantsPage(t, "another page", part{Text: &lisbon}); in.Document != "Lisbon.md" {
				t.Error(in.Document)
			}
			// The model has the first page from before, and only what is new in it comes along.
			c.about(t, "Porto.md")
			in, all := c.ask(t, "3")
			in.wantsPage(t, "back to the first page", part{Unchanged: true})
			c.once(t, all, "# Porto", "# Lisbon")
			edit(t, c.store, vault.SourceBrowser, "Porto-md", porto+"\nOne more line.\n")
			c.about(t, "Porto.md")
			if in, _ = c.ask(t, "4"); in.Editable == nil || len(in.Editable.Changes) != 1 || !strings.Contains(in.Editable.Changes[0].New, "One more line.") {
				t.Errorf("%+v", in.Editable)
			}
			// It stays one chat, in its own place.
			list := chatsOf(t, c.mux, "").Chats
			if len(list) != 1 || list[0].DocumentID != home {
				t.Errorf("%+v", list)
			}
			var pages []string
			if home == "" {
				for _, m := range ownChatOf(t, c.mux, "chat").Messages {
					pages = append(pages, m.PageID)
				}
			} else {
				for _, m := range messagesOf(t, c.mux) {
					pages = append(pages, m.PageID)
				}
			}
			if want := []string{"Porto-md", "", "Lisbon-md", "", "Porto-md", "", "Porto-md", ""}; !slices.Equal(pages, want) {
				t.Error(pages)
			}
		})
	}
}

// Without a note beside it, a chat of its own is about none again.
func TestThePageCanBeClosed(t *testing.T) {
	c := ruled(t)
	c.q = RunRequest{ConversationID: "chat"}
	c.about(t, "Thesis/One.md")
	in, _ := c.ask(t, "1")
	in.wants(t, "beside the note", germanProject, "", &noteWords{Text: "Only in rhymes."}, "")
	c.q = RunRequest{ConversationID: "chat"}
	c.write("")
	in, _ = c.ask(t, "2")
	if in.Document != "" || in.Editable != nil || in.NoteInstructions != nil || in.AboutNote != noneInTheNote {
		t.Errorf("%+v", in.input)
	}
}

func TestChangesOfTheOpenPageAndOfOthers(t *testing.T) {
	c := ruled(t)
	c.answer = func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if len(in.Messages) == 2 {
			sendTool(w, "1", "patch_note", `{"id":"Main.md","edits":[{"expectedText":"two","replacement":"three"}]}`)
			return
		}
		sendTool(w, "2", "patch_note", `{"id":"Thesis/One.md","finalReply":"Done.","edits":[{"expectedText":"Text.","replacement":"Words."}]}`)
	}
	c.q = RunRequest{DocumentID: "main", ConversationID: "chat", BaseRevision: 1}
	c.about(t, "Thesis/One.md")
	c.q.ID, c.q.Prompt = "1", "Change both"
	_, final := runEvents(t, c.mux, c.q)
	// The page is the one that the browser has open, and the note of the chat is another one.
	if len(final.Edits) != 1 || final.Edits[0].Expected != "Text." || len(final.Actions) != 1 || final.Actions[0].Path != "Main.md" {
		t.Fatalf("%+v", final)
	}
	call(t, c.mux, "POST", "/api/ai/runs/1/changes", ChangesClaim{}, 200)
	if got := read(t, c.store, "Thesis/One.md").Text; !strings.HasSuffix(got, "Words.\n") {
		t.Error(got)
	}
	if got := read(t, c.store, "Main.md").Text; got != "one three" {
		t.Error(got)
	}
}

func TestPartsOfSeveralNotes(t *testing.T) {
	c := ruled(t)
	addNotes(t, c.store, map[string]string{"Porto.md": "The bridge is old.\n"})
	c.q = RunRequest{ID: "parts", DocumentID: "main", ConversationID: "chat", Prompt: "Compare them"}
	c.about(t, "Thesis/One.md")
	from := strings.Index(c.q.Text, "Text.")
	home := Passage{ID: 1, From: 4, To: 7, Quote: "two"}
	other := Passage{ID: 2, From: 4, To: 10, Quote: "bridge", Note: "Porto-md"}
	here := Passage{ID: 3, From: from, To: from + 5, Quote: "Text.", Note: ruledNote}
	c.q.Passages = []Passage{home, other, here}
	w := prepared(t, c.Service, c.q)
	want := []pointedPart{
		{ID: "@quote:1", Path: "Main.md", Hash: w.hash("main"), Text: "two"},
		{ID: "@quote:2", Path: "Porto.md", Hash: w.hash("Porto-md"), Text: "bridge"},
	}
	if in := w.in; !slices.Equal(in.Parts, want) || in.Editable == nil || plainPart(t, in.Editable) != "Text." || !in.Selection {
		t.Errorf("%+v", in)
	}
	if around := []fragment{{File: "Main.md", Text: "one two"}, {File: "Porto.md", Text: "The bridge is old.\n"}}; !reflect.DeepEqual(w.in.ReadOnly, around) {
		t.Errorf("%+v", w.in.ReadOnly)
	}
	// Those of other notes have no place that has to be right, and go along without a page too.
	other.From, other.To = 0, 0
	own := inOwnChat("own", "chat", "What is it?")
	own.Passages = []Passage{other}
	if in := prepared(t, c.Service, own).in; !slices.Equal(in.Parts, want[1:]) && in.Parts[0].Text != "bridge" {
		t.Errorf("%+v", in)
	}
	for _, bad := range []Passage{
		{ID: 1, Note: "Porto-md"},
		{ID: 1, Note: "../Porto", Quote: "bridge"},
		{ID: 1, Note: "Porto-md", File: "paper", Quote: "bridge"},
		{ID: 1, Note: ruledNote, From: 1, To: 4, Quote: "bridge"},
	} {
		c.q.Passages = []Passage{bad}
		if _, err := c.prepare(c.q); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}

func TestOnlyAMessageOfAChatHasAnotherPage(t *testing.T) {
	c := ruled(t)
	for name, change := range map[string]func(*RunRequest){
		"a comment":     func(q *RunRequest) { q.ThreadID, q.ConversationID, q.Selection = "thread", "", &Selection{} },
		"a new picture": func(q *RunRequest) { q.NewPicture, q.ConversationID = &NewPicture{}, "" },
		"a wrong ID":    func(q *RunRequest) { q.PageID = "../main" },
		"a gone note":   func(q *RunRequest) { q.PageID = "gone" },
	} {
		q := snapshot("bad", "one two")
		q.DocumentID, q.PageID, q.ConversationID = ruledNote, "main", "chat"
		change(&q)
		if _, err := c.prepare(q); err == nil {
			t.Error("accepted", name)
		}
	}
}

// A file has the page to itself, so there is no note.
func TestAFileBesideAChat(t *testing.T) {
	c := ruled(t)
	addAsset(t, c.store, "plan", "Plan.txt", []byte("Monday"))
	q := inOwnChat("file", "chat", "What is on Monday?")
	q.Open = &OpenFile{ID: "plan"}
	if in := prepared(t, c.Service, q).in; in.Open == nil || in.Open.Path != "Plan.txt" || in.Document != "" {
		t.Errorf("%+v", in)
	}
}

func TestAMessageWaitsWithItsPage(t *testing.T) {
	_, store, mux, let, asked := queue(t)
	addNotes(t, store, map[string]string{"Porto.md": "The bridge is old.\n"})
	call(t, mux, "POST", "/api/ai/runs", firstMessage(), 200)
	next := RunRequest{
		ID: "second", Joined: []string{"second"}, DocumentID: "main", PageID: "Porto-md", ConversationID: "chat", Prompt: "What is this?",
		Passages: []Passage{{ID: 1, From: 4, To: 10, Quote: "bridge", Note: "Porto-md"}, {ID: 2, From: 4, To: 7, Quote: "two"}},
	}
	call(t, mux, "PUT", "/api/ai/runs/first/next", next, 204)
	edit(t, store, vault.SourceBrowser, "Porto-md", "See: The bridge is old.\n")
	let <- "First answer"
	let <- "Second answer"
	eventually(t, "it did not go out", func() bool { return len(turnsOf(t, mux)) == 4 })
	in := asked()[1]
	if in.Document != "Porto.md" || *in.Editable.Text != "bridge" || in.Editable.From != 9 || len(in.Parts) != 1 || in.Parts[0].Path != "Main.md" {
		t.Errorf("%+v", in.input)
	}
	if m := turnsOf(t, mux)[2]; m.PageID != "Porto-md" || m.Passages[0].From != 9 || m.Passages[1].From != 4 {
		t.Errorf("%+v", m)
	}
}
