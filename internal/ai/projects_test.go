package ai

import (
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
		kept, err := w.transcript()
		if err != nil || strings.Contains(kept[0].Content.(string), `"projects"`) {
			t.Error("the next message would have them twice", err)
		}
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

func revisionOf(t *testing.T, store *vault.Store, id string) int64 {
	t.Helper()
	doc, err := store.Read(id)
	if err != nil {
		t.Fatal(err)
	}
	return doc.Revision
}
