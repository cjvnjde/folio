package ai

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
)

// practice adds a note whose name has an accent. Its ID can't have one.
func practice(t *testing.T, store *vault.Store, path, text string) {
	t.Helper()
	if _, err := store.Apply(vault.Operation{Kind: "create", OpID: "practice", EntityID: "practice", DeviceID: "practice", DeviceSequence: 1, Path: path, Text: text}); err != nil {
		t.Fatal(err)
	}
}

// A model and the owner write "ü" as one letter. Files from a Mac have a "u" with a
// separate mark.
func TestToolsWithEitherFormOfAnAccent(t *testing.T) {
	for _, names := range [][2]string{{"U\u0308bung", "\u00dcbung"}, {"\u00dcbung", "U\u0308bung"}} {
		stored, typed := names[0], names[1]
		s, store, _ := fixture(t, nil)
		practice(t, store, stored+"/"+stored+" 1.md", "Fu\u0308r alle: die "+stored+" am Montag")
		w := prepared(t, s, snapshot("forms", "one two"))
		note := `"id":"` + typed + "/" + typed + ` 1.md"`
		for _, step := range []struct{ tool, args, want string }{
			{"lookup", `{"path":"` + typed + "/" + typed + ` 1.md"}`, `"path":"` + stored + "/" + stored + ` 1.md"`},
			{"read", `{` + note + `}`, "die " + stored},
			{"list", `{"folder":"` + typed + `"}`, stored + " 1.md"},
			{"search", `{"query":"montag","folder":"` + typed + `"}`, stored + " 1.md"},
			{"search", `{"query":"` + typed + ` montag"}`, "die " + stored + " am Montag"},
			{"grep", `{"path":"` + typed + "/" + typed + ` 1.md","pattern":"` + typed + `"}`, "die " + stored},
			{"create_note", `{"path":"` + typed + `/New.md","text":"new"}`, `{"path":"` + stored + `/New.md"}`},
			{"move_entry", `{"id":"Other.md","path":"` + typed + `/Other.md"}`, `{"path":"` + stored + `/Other.md"}`},
			// Nothing new may look the same as what is there.
			{"create_note", `{"path":"` + typed + "/" + typed + ` 1.md","text":"new"}`, `"code":"exists"`},
			{"create_folder", `{"path":"` + typed + `"}`, `"code":"exists"`},
			{"move_entry", `{"id":"Extra.md","path":"` + typed + "/" + typed + ` 1.md"}`, `"code":"exists"`},
			{"duplicate_file", `{"sourceId":"Extra.md","path":"` + typed + "/" + typed + ` 1.md"}`, `"code":"exists"`},
			{"patch_note", `{` + note + `,"edits":[{"expectedText":"die ` + typed + ` am Montag","replacement":"am Dienstag"}]}`, `{"path":"` + stored + "/" + stored + ` 1.md"}`},
		} {
			if got := use(t, w, step.tool, step.args); !strings.Contains(got, step.want) {
				t.Errorf("%s %s: %s", step.tool, step.args, got)
			}
		}
		_, actions := w.proposal()
		if got := summed(actions); strings.Contains(got, "create_folder") || !strings.Contains(got, "die "+stored+" am Montag=am Dienstag") {
			t.Error(got)
		}
	}
}

// The name of a file that the owner shared by name only is all that a search may find.
func TestAnAccentInTheNameOfALinkedFile(t *testing.T) {
	s, store, _ := fixture(t, nil)
	practice(t, store, "U\u0308bung.md", "secret")
	q := snapshot("linked", "one two")
	q.LinkIDs = []string{"practice"}
	w := prepared(t, s, q)
	if got := use(t, w, "search", `{"query":"Übung"}`); !strings.Contains(got, "U\u0308bung.md") || strings.Contains(got, "secret") {
		t.Error(got)
	}
}

func TestChatsWithEitherFormOfAnAccent(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
		sendChunks(w, "Fu\u0308nf sch\u00f6ne Orte")
	})
	practice(t, store, "U\u0308bung.md", "text")
	q := snapshot("run", "text")
	q.DocumentID, q.ConversationID, q.Prompt = "practice", "chat", "Trains"
	if _, done := runEvents(t, mux, q); done.Error != "" {
		t.Fatal(done.Error)
	}
	for search, excerpt := range map[string]string{
		"Übung":             "",
		"U\u0308bung":       "",
		"fünf scho\u0308ne": "Fünf schöne Orte",
	} {
		list := chatsOf(t, mux, "?search="+url.QueryEscape(search)).Chats
		if len(list) != 1 || list[0].Excerpt != excerpt {
			t.Errorf("%q finds %+v", search, list)
		}
	}
}

func TestANewPictureBesideOneInAnotherForm(t *testing.T) {
	s, store, _ := fixture(t, nil)
	practice(t, store, "assets/U\u0308bung.md", "")
	w := prepared(t, s, snapshot("picture", "one two"))
	if got := (&tools.Call{Files: w.staged}).Unused("\u00dcbung", "md"); got != "assets/\u00dcbung (2).md" {
		t.Error(got)
	}
}

// What a task may change is the page or folder that its prompt names, in either form.
func TestATaskForAPageInAnotherForm(t *testing.T) {
	const one, two = "\u00dcbung", "U\u0308bung"
	for _, tc := range []struct {
		there, writes string
		refused       string
		allowed, page string
	}{
		{two + "/Plan.md", one + "/Plan.md", `create_note {"path":"` + one + `/Other.md","text":"x"}`, `write_note {"id":"` + one + `/Plan.md","text":"new"}`, two + "/Plan.md"},
		{one + ".md", two + ".md", `create_note {"path":"Other place.md","text":"x"}`, `write_note {"id":"` + one + `.md","text":"new"}`, one + ".md"},
		{two + "/Plan.md", one, `create_note {"path":"` + one + `en/New.md","text":"x"}`, `create_note {"path":"` + one + `/New.md","text":"new"}`, two + "/New.md"},
		// Its first run makes the page, in the folder that is there.
		{two + "/Plan.md", one + "/New.md", `write_note {"id":"` + one + `/Plan.md","text":"x"}`, `create_note {"path":"` + one + `/New.md","text":"new"}`, two + "/New.md"},
		// A model writes a new name with one letter, also if the prompt has it otherwise.
		{"A.md", two + ".md", `create_note {"path":"A2.md","text":"x"}`, `create_note {"path":"` + one + `.md","text":"new"}`, one + ".md"},
	} {
		calls := []string{tc.refused, tc.allowed}
		round := 0
		s, store, mux, now := taskFixture(t, strings.Replace(taskText, "Today.md", tc.writes, 1), func(w http.ResponseWriter, _ *http.Request, in providerInput) {
			if last := in.Messages[len(in.Messages)-1].Content; round > 0 && strings.Contains(last, `"code":"out_of_scope"`) != (round == 1) {
				t.Errorf("%s: got %s", calls[round-1], last)
			}
			if round == len(calls) {
				sendChunks(w, "Done.")
				return
			}
			name, args, _ := strings.Cut(calls[round], " ")
			round++
			sendTool(w, strconv.Itoa(round), name, args)
		})
		practice(t, store, tc.there, "old")
		turnOn(t, mux)
		*now = now.Add(24 * time.Hour)
		due(t, s)
		task := seen(t, mux)
		if task.Writes != tc.writes || task.New || task.Last == nil || task.Last.Failed || len(task.Last.Pages) != 1 {
			t.Errorf("%q: %+v %+v", tc.writes, task, task.Last)
		}
		if got := textOf(t, store, tc.page); got != "new" {
			t.Errorf("%q: %q is %q", tc.writes, tc.page, got)
		}
	}
}

// twins has two notes that look the same, which not every file system can keep.
type twins struct{ library }

func (f twins) Tree() ([]vault.Entry, int64) {
	tree, cursor := f.library.Tree()
	for _, name := range []string{"e\u0302\u0323.md", "e\u0323\u0302.md"} {
		tree = append(tree, vault.Entry{ID: name, Path: name, Kind: vault.KindNote})
	}
	return tree, cursor
}

func TestATaskForAPageThatLooksLikeSeveral(t *testing.T) {
	s, _, mux, _ := taskFixture(t, strings.Replace(taskText, "Today", "\u1ec7", 1), nil)
	s.docs = twins{s.docs}
	if got := seen(t, mux).Problem; !strings.HasPrefix(got, "Write e\u0302\u0323.md") {
		t.Error(got)
	}
}
