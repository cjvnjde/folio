package ai

import (
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestAMessageHasTheProjectsOfAllFoldersAroundTheNote(t *testing.T) {
	s, store, _ := fixture(t, nil)
	long := strings.Repeat("ä", projectBytes)
	addNotes(t, store, map[string]string{
		"Project.md": "Write short sentences.\n", "Science/Project.md": "Cite the paper.", "Science/Thesis/Project.md": long,
		"Science/Thesis/Draft/Project.md": " \n", "Trips/Project.md": "Only by train.", "Science/Thesis/Draft/One.md": "one two",
	})
	const science, draft = "Science-Project-md", "Science-Thesis-Draft-One-md"

	about := func(id, text string) []project {
		t.Helper()
		q := snapshot("ask", text)
		q.DocumentID, q.BaseRevision = id, revisionOf(t, store, id)
		w := prepared(t, s, q)
		var read []string
		for _, one := range w.activity {
			read = append(read, one.Text+" "+one.Path)
		}
		for _, one := range w.in.Projects {
			if slices.Contains(read, "Read "+one.Path) != (one.Text != "") {
				t.Errorf("the owner sees %q", read)
			}
		}
		return w.in.Projects
	}
	all := project{Path: "Project.md", Text: "Write short sentences."}
	want := []project{
		all, {Path: "Science/Project.md", Text: "Cite the paper."},
		{Path: "Science/Thesis/Project.md", Text: long[:projectBytes], More: true},
	}
	if got := about(draft, "one two"); !reflect.DeepEqual(got, want) {
		t.Errorf("a note: %.200v", got)
	}
	// The project note itself is open, with text that is not saved yet.
	if got := about(science, "Cite the book."); !reflect.DeepEqual(got, []project{all, {Path: "Science/Project.md", Text: "Cite the book."}}) {
		t.Errorf("a project note: %v", got)
	}

	// A chat of its own has those of the files that go along.
	chat := RunRequest{ID: "own", Prompt: "Hello"}
	if got := prepared(t, s, chat).in.Projects; !reflect.DeepEqual(got, []project{all}) {
		t.Errorf("a chat of its own: %v", got)
	}
	chat.ContextIDs = []string{draft}
	if got := prepared(t, s, chat).in.Projects; !reflect.DeepEqual(got, want) {
		t.Errorf("a file in a chat of its own: %.200v", got)
	}
	chat.ContextIDs, chat.LinkIDs = nil, []string{draft}
	if got := prepared(t, s, chat).in.Projects; !reflect.DeepEqual(got, []project{all}) {
		t.Errorf("a link in a chat of its own: %v", got)
	}
}

func TestManyProjectsHaveALimit(t *testing.T) {
	s, store, _ := fixture(t, nil)
	notes := map[string]string{"a/b/c/d/Note.md": "one two"}
	for _, folder := range []string{"a", "a/b", "a/b/c", "a/b/c/d"} {
		notes[folder+"/Project.md"] = strings.Repeat(folder[len(folder)-1:], projectBytes)
	}
	addNotes(t, store, notes)
	q := snapshot("ask", "one two")
	q.DocumentID, q.BaseRevision = "a-b-c-d-Note-md", revisionOf(t, store, "a-b-c-d-Note-md")
	got := prepared(t, s, q).in.Projects
	if len(got) != 4 || !reflect.DeepEqual(got[0], project{Path: "a/Project.md", More: true}) || got[3].Text != strings.Repeat("d", projectBytes) || got[3].More {
		t.Errorf("%.200v", got)
	}
}

func TestATaskHasTheProjectsOfItsTarget(t *testing.T) {
	s, store, _, now := taskFixture(t, "---\nschedule: every day at 8:00\nwrites: Thesis/Log/\n---\nWrite the log.\n", nil)
	addNotes(t, store, map[string]string{"Thesis/Project.md": "In German.", "Thesis/Log/Project.md": "One line a day.", "Trips/Project.md": "Only by train."})
	task, _, err := s.task(taskID)
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.planFor(task)
	if err != nil {
		t.Fatal(err)
	}
	w, err := s.prepareTask(p, nil, *now)
	if err != nil {
		t.Fatal(err)
	}
	if want := []project{{Path: "Thesis/Project.md", Text: "In German."}, {Path: "Thesis/Log/Project.md", Text: "One line a day."}}; !reflect.DeepEqual(w.in.Projects, want) {
		t.Errorf("%v", w.in.Projects)
	}
	for _, about := range []*work{w, prepared(t, s, snapshot("ask", "one two"))} {
		if !strings.Contains(about.instructions(), aboutProjects) {
			t.Error("the model doesn't know what projects are")
		}
	}
}

// ruleChat is a chat about a note in a project, with what the model got for each message.
type ruleChat struct {
	*Service
	store  *vault.Store
	mux    http.Handler
	q      RunRequest
	seen   []providerInput
	answer func(w http.ResponseWriter, r *http.Request, in providerInput)
}

const ruledNote, ruledProject = "Thesis-One-md", "Thesis-Project-md"

func ruled(t *testing.T) *ruleChat {
	t.Helper()
	c := &ruleChat{answer: func(w http.ResponseWriter, _ *http.Request, _ providerInput) { sendChunks(w, "ok") }}
	c.Service, c.store, c.mux = fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if !in.sums() {
			c.seen = append(c.seen, in)
		}
		c.answer(w, r, in)
	})
	const text = "---\ninstructions: Only in rhymes.\n---\nText.\n"
	addNotes(t, c.store, map[string]string{"Thesis/Project.md": "Write in German.", "Thesis/One.md": text})
	c.q = RunRequest{DocumentID: ruledNote, ConversationID: "chat", BaseRevision: 1}
	c.write(text)
	return c
}

// write is what the owner types, without saving it.
func (c *ruleChat) write(text string) { c.q.Text, c.q.Hash = text, hashOf(text) }

// ask sends a message, and returns what the model got with it and all that it got.
func (c *ruleChat) ask(t *testing.T, id string) (providerInput, string) {
	t.Helper()
	c.q.ID, c.q.Prompt = id, "question "+id
	_, e := runEvents(t, c.mux, c.q)
	if e.Error != "" {
		t.Fatal(e.Error)
	}
	in := c.seen[len(c.seen)-1]
	return in, in.said() + "\n" + in.Messages[len(in.Messages)-1].Content
}

func (in providerInput) wants(t *testing.T, when string, projects []project, aboutProjects string, note *noteWords, aboutNote string) {
	t.Helper()
	if want := (sentRules{projects, aboutProjects, note, aboutNote}); !reflect.DeepEqual(in.sentRules, want) {
		t.Errorf("%s: got %+v, want %+v", when, in.sentRules, want)
	}
}

func (c *ruleChat) once(t *testing.T, all string, texts ...string) {
	t.Helper()
	for _, text := range texts {
		if n := strings.Count(all, text); n != 1 {
			t.Errorf("%q is there %d times: %s", text, n, all)
		}
	}
}

var germanProject = []project{{Path: "Thesis/Project.md", Text: "Write in German."}}

func TestAChatHasTheRulesOfTheOwnerOnce(t *testing.T) {
	c := ruled(t)
	rhymes := &noteWords{Text: "Only in rhymes."}
	in, _ := c.ask(t, "1")
	in.wants(t, "the first message", germanProject, "", rhymes, "")
	for _, id := range []string{"2", "3"} {
		in, all := c.ask(t, id)
		in.wants(t, "message "+id, nil, "", nil, "")
		c.once(t, all, "Write in German.", `"noteInstructions"`)
	}
	// The provider has all of it in its cache, or the transcripts, which have it too.
	for i, m := range c.seen[1].Messages {
		if i < len(c.seen[1].Messages)-1 && !reflect.DeepEqual(m, c.seen[2].Messages[i]) {
			t.Errorf("message %d changed: %+v, %+v", i, m, c.seen[2].Messages[i])
		}
	}

	// Only what changed comes again, also when it is not saved yet.
	c.write("---\ninstructions: Only in prose.\n---\nText.\n")
	in, _ = c.ask(t, "4")
	in.wants(t, "new instructions", nil, "", &noteWords{Text: "Only in prose."}, newNoteWords)
	edit(t, c.store, vault.SourceBrowser, ruledProject, "Write in French.")
	in, _ = c.ask(t, "5")
	in.wants(t, "an edited project", []project{{Path: "Thesis/Project.md", Text: "Write in French."}}, newProjects, nil, "")
	in, _ = c.ask(t, "6")
	in.wants(t, "after both", nil, "", nil, "")

	// The note goes to a folder without a project, and loses its instructions.
	if _, err := c.store.Apply(vault.Operation{Kind: vault.OpKindMove, OpID: "move", EntityID: ruledNote, Path: "One.md", BaseRevision: 1, DeviceID: "move", DeviceSequence: 1}); err != nil {
		t.Fatal(err)
	}
	c.write("Text.\n")
	in, _ = c.ask(t, "7")
	in.wants(t, "none any more", nil, noProjects, nil, noneInTheNote)
	in, _ = c.ask(t, "8")
	in.wants(t, "still none", nil, "", nil, "")
	addNotes(t, c.store, map[string]string{"Project.md": "In verse."})
	in, _ = c.ask(t, "9")
	in.wants(t, "a new one", []project{{Path: "Project.md", Text: "In verse."}}, "", nil, "")
}

// The list behind Worked for names what an answer goes by, also when it came earlier.
func TestTheOwnerSeesTheRulesOfEachAnswer(t *testing.T) {
	c := ruled(t)
	for _, id := range []string{"1", "2"} {
		c.q.ID, c.q.Prompt = id, "Hello"
		_, e := runEvents(t, c.mux, c.q)
		var lines []string
		for _, one := range e.Activity {
			lines = append(lines, one.Text+" "+one.Path)
		}
		if want := []string{"Read the instructions in Thesis/One.md", "Read Thesis/Project.md"}; !slices.Equal(lines, want) {
			t.Errorf("message %s: %q", id, lines)
		}
	}
}

func TestAColdChatHasTheRulesOnce(t *testing.T) {
	c := ruled(t)
	c.ask(t, "1")
	c.warm = 0
	in, all := c.ask(t, "2")
	in.wants(t, "from the transcripts", nil, "", nil, "")
	c.once(t, all, "Write in German.", "question 1", `"noteInstructions"`)
	// A chat from before Folio kept them has to get them again.
	if _, err := c.db.Exec(`UPDATE ai_turns SET transcript=''`); err != nil {
		t.Fatal(err)
	}
	in, all = c.ask(t, "3")
	in.wants(t, "an old chat", germanProject, "", &noteWords{Text: "Only in rhymes."}, "")
	c.once(t, all, "Write in German.", "question 1")
}

func TestTheRulesComeAgainAfterASummary(t *testing.T) {
	c := ruled(t)
	summaries := 0
	c.answer = func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if in.sums() {
			summaries++
			sendChunks(w, "All of it.")
			return
		}
		sendChunks(w, "ok"+strings.Repeat(" word", 12_000))
	}
	c.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 32_000}})
	for id := 1; summaries == 0 && id < 9; id++ {
		in, all := c.ask(t, fmt.Sprint(id))
		c.once(t, all, "Write in German.", `"noteInstructions"`)
		if again := len(in.Projects) > 0 && in.NoteInstructions != nil && in.AboutProjects+in.AboutNote == ""; again != (id == 1 || summaries > 0) {
			t.Errorf("message %d after %d summaries: %+v", id, summaries, in.sentRules)
		}
	}
	if summaries == 0 {
		t.Fatal("the chat was never too long")
	}
	in, all := c.ask(t, "last")
	if c.once(t, all, "Write in German."); summaries == 1 && in.Projects != nil {
		t.Error("the message with the summary has them already")
	}
}

// Another version of a message doesn't know what came in the first one.
func TestEachVersionOfAChatHasItsRules(t *testing.T) {
	c := ruled(t)
	c.ask(t, "1")
	edit(t, c.store, vault.SourceBrowser, ruledProject, "Write in French.")
	c.ask(t, "2")
	french := []project{{Path: "Thesis/Project.md", Text: "Write in French."}}
	first, none := "1", ""
	c.q.After = &first
	in, _ := c.ask(t, "2-again")
	in.wants(t, "another second message", french, newProjects, nil, "")
	c.q.After = &none
	in, _ = c.ask(t, "1-again")
	in.wants(t, "another first message", french, "", &noteWords{Text: "Only in rhymes."}, "")
}

func TestAStoppedAnswerKeepsItsRules(t *testing.T) {
	c := ruled(t)
	c.answer = func(w http.ResponseWriter, r *http.Request, _ providerInput) {
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"So far I found\"}}]}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	c.q.ID, c.q.Prompt = "1", "Look"
	stopAt(t, c.Service, c.mux, c.q, "So far I ")
	c.answer = func(w http.ResponseWriter, _ *http.Request, _ providerInput) { sendChunks(w, "ok") }
	for i, id := range []string{"2", "3"} {
		if i == 1 {
			c.warm = 0
		}
		in, all := c.ask(t, id)
		in.wants(t, "message "+id, nil, "", nil, "")
		c.once(t, all, "Write in German.", `"noteInstructions"`, "So far")
	}
}

// A run that goes on after a restart gets the same as before.
func TestARunThatGoesOnHasItsRules(t *testing.T) {
	c := ruled(t)
	c.ask(t, "1")
	waiting := make(chan struct{})
	c.answer = func(_ http.ResponseWriter, r *http.Request, _ providerInput) {
		close(waiting)
		<-r.Context().Done()
	}
	c.q.ID, c.q.Prompt, c.q.Now = "2", "Go on", "2026-12-28T10:00:00Z"
	call(t, c.mux, "POST", "/api/ai/runs", c.q, 200)
	<-waiting
	c.Close()
	c.answer = func(w http.ResponseWriter, _ *http.Request, _ providerInput) { sendChunks(w, "ok") }
	_, mux := restarted(t, c.Service, c.store)
	followed(t, mux, "2")
	if before, after := c.seen[1].Messages, c.seen[len(c.seen)-1].Messages; len(c.seen) != 3 || !reflect.DeepEqual(before, after) {
		t.Errorf("%d requests: %+v, %+v", len(c.seen), before, after)
	}
}

func TestAChatOfItsOwnKeepsItsProjects(t *testing.T) {
	c := ruled(t)
	c.q = RunRequest{ConversationID: "own", ContextIDs: []string{ruledNote}}
	in, _ := c.ask(t, "1")
	// The property of a note that only goes along is data.
	in.wants(t, "with a file", germanProject, "", nil, "")
	c.q.ContextIDs = nil
	in, _ = c.ask(t, "2")
	in.wants(t, "without one", nil, "", nil, "")
	addNotes(t, c.store, map[string]string{"Project.md": "Short."})
	in, _ = c.ask(t, "3")
	in.wants(t, "another one", append([]project{{Path: "Project.md", Text: "Short."}}, germanProject...), newProjects, nil, "")
}

func TestInstructionsOfTheOpenNote(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addNotes(t, store, map[string]string{"Other.md": "---\ninstructions: No.\n---\n"})
	const header = "---\ninstructions: |\n  Short.\n  In German.\n---\n"
	long := header + strings.Repeat("Many words. ", wholeScopeBytes/10)
	for name, tc := range map[string]struct {
		text   string
		change func(*RunRequest)
		want   *noteWords
	}{
		"a short note": {header, func(*RunRequest) {}, &noteWords{Text: "Short.\nIn German."}},
		"a long note":  {long, func(*RunRequest) {}, &noteWords{Text: "Short.\nIn German."}},
		"a selection": {long + "end", func(q *RunRequest) {
			q.Selection = &Selection{From: len(long), To: len(long) + 3, Quote: "end"}
		}, &noteWords{Text: "Short.\nIn German."}},
		"too long":         {"---\ninstructions: " + strings.Repeat("a", projectBytes+1) + "\n---\n", func(*RunRequest) {}, &noteWords{strings.Repeat("a", projectBytes), true}},
		"another note":     {"one two", func(q *RunRequest) { q.ContextIDs = []string{"Other-md"} }, nil},
		"broken":           {"---\ninstructions: Tone: formal\n---\n", func(*RunRequest) {}, nil},
		"of another shape": {"---\ninstructions: true\n---\n", func(*RunRequest) {}, nil},
	} {
		q := snapshot("ask", tc.text)
		tc.change(&q)
		w := prepared(t, s, q)
		if !reflect.DeepEqual(w.in.NoteInstructions, tc.want) {
			t.Errorf("%s: %.100v", name, w.in.NoteInstructions)
		}
		if told := slices.ContainsFunc(w.activity, func(a Activity) bool { return a.Text == "Read the instructions in" && a.Path == "Main.md" }); told != (tc.want != nil) {
			t.Errorf("%s: the owner sees %+v", name, w.activity)
		}
		if said := strings.Contains(strings.Join(w.in.Omissions, ""), "not valid YAML"); said != (name == "broken") {
			t.Errorf("%s: %q", name, w.in.Omissions)
		}
	}
}

func TestACommentFollowsTheNote(t *testing.T) {
	c := ruled(t)
	const body = "---\ninstructions: Only in rhymes.\n---\n"
	thread := vault.Thread{ID: "t", DocumentID: ruledNote, Quote: "Text", From: len(body), To: len(body) + 4, Status: vault.ThreadStatusOpen, Messages: []vault.Message{{ID: "m", Author: "you", Text: "Better?"}}}
	if _, err := c.store.Apply(vault.Operation{Kind: vault.OpKindThread, OpID: "comment", EntityID: ruledNote, BaseRevision: 1, DeviceID: "comment", DeviceSequence: 1, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
	doc, err := c.store.Read(ruledNote)
	if err != nil || len(doc.Threads) != 1 {
		t.Fatal(doc.Threads, err)
	}
	c.q.ConversationID, c.q.ThreadID, c.q.BaseRevision = "", "t", doc.Revision
	c.q.Selection = &Selection{From: len(body), To: len(body) + 4, Quote: "Text"}
	for _, id := range []string{"1", "2"} { // Each one is on its own.
		in, _ := c.ask(t, id)
		in.wants(t, "comment "+id, germanProject, "", &noteWords{Text: "Only in rhymes."}, "")
	}
}

func revisionOf(t *testing.T, store *vault.Store, id string) int64 {
	t.Helper()
	doc, err := store.Read(id)
	if err != nil {
		t.Fatal(err)
	}
	return doc.Revision
}
