package ai

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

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
			{"search_note", `{` + note + `,"query":"` + typed + `"}`, "die " + stored},
			{"create_note", `{"path":"` + typed + `/New.md","text":"new"}`, `{"path":"` + stored + `/New.md"}`},
			{"move_entry", `{"id":"Other.md","path":"` + typed + `/Other.md"}`, `{"path":"` + stored + `/Other.md"}`},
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
