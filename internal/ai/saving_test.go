package ai

import (
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
)

// script answers with these calls one after the other, and then in words. Each call has to
// work, or what a test expects of the steps after it says nothing.
func script(t *testing.T, steps ...string) func(http.ResponseWriter, *http.Request, providerInput) {
	return func(w http.ResponseWriter, r *http.Request, in providerInput) {
		done, result := 0, ""
		for _, m := range in.Messages {
			if m.Role == "tool" {
				done, result = done+1, m.Content
			}
		}
		if done > 0 {
			if step, wrong := strings.CutPrefix(steps[done-1], failingStep); isProblem(result) != wrong {
				t.Errorf("%s: got %s", step, result)
			}
		}
		if done == len(steps) {
			sendChunks(w, "Done.")
			return
		}
		name, args, _ := strings.Cut(strings.TrimPrefix(steps[done], failingStep), " ")
		sendTool(w, "c"+name, name, args)
	}
}

const failingStep = "failing: "

// failing is a step of a script that must not work.
func failing(step string) string { return failingStep + step }

func TestChangesAreSavedWithoutABrowser(t *testing.T) {
	s, store, mux := fixture(t, script(t,
		`create_folder {"path":"Films"}`,
		`create_note {"path":"Films/Slow.md","text":"See [[Extra]]."}`,
		`create_note {"path":"Deep/er/Note.md","text":"in two new folders"}`,
		`patch_note {"id":"Main.md","edits":[{"expectedText":"two","replacement":"two and three"}]}`,
		`patch_note {"id":"Other.md","edits":[{"expectedText":"not","replacement":"never"}]}`,
		`guide {"topic":"comments"}`,
		`create_thread {"id":"Other.md","quote":"attached","text":"Why?"}`,
		`move_entry {"id":"Extra.md","path":"Films/Extra.md"}`,
		`move_entry {"id":"Deep/er","path":"Deeper"}`,
		`duplicate_file {"sourceId":"data.csv","path":"Films/data.csv"}`,
		`patch_note {"id":"Films/data.csv","edits":[{"expectedText":"2","replacement":"3"}]}`,
		`trash {"id":"old.csv"}`,
	))
	s.takeTimeout = time.Millisecond
	addAsset(t, store, "data", "data.csv", []byte("a,b\n1,2\n"))
	addAsset(t, store, "old", "old.csv", []byte("x"))
	// The editor had words that were not on the server yet.
	_, final := runEvents(t, mux, snapshot("alone", "zero one two"))
	if final.Error != "" {
		t.Fatal(final.Error)
	}
	eventually(t, "nothing was saved", func() bool { return outcomes(t, s, "alone") != OutcomePending })
	if got := outcomes(t, s, "alone"); got != OutcomeApplied {
		t.Fatal(got)
	}
	for path, want := range map[string]string{
		"Films/Slow.md": "See [[Extra]].", "Deeper/Note.md": "in two new folders", "Other.md": "never attached", "Films/Extra.md": "explicit reference",
		"Main.md": "one two and three",
	} {
		if got := read(t, store, path).Text; got != want {
			t.Errorf("%s: %q", path, got)
		}
	}
	for path, want := range map[string]string{"data.csv": "a,b\n1,2\n", "Films/data.csv": "a,b\n1,3\n"} {
		if got := string(contentOf(t, store, path)); got != want {
			t.Errorf("%s: %q", path, got)
		}
	}
	threads := read(t, store, "Other.md").Threads
	if len(threads) != 1 || threads[0].Status != vault.ThreadStatusOpen || threads[0].Quote != "attached" || threads[0].From != 6 || threads[0].Messages[0].Author != "ai" {
		t.Errorf("%+v", threads)
	}
	if e := read(t, store, "old.csv"); e.ID != "" {
		t.Error("not in the trash")
	}
	// The words of the editor come later and lose nothing.
	r, err := store.Apply(vault.Operation{Kind: "edit", OpID: "typed", EntityID: "main", DeviceID: "test", DeviceSequence: 10, BaseRevision: 1, BaseText: new("one two"), Text: "zero one two", EditedAt: time.Now()})
	if err != nil || r.Text != "zero one two and three" {
		t.Fatal(r.Text, err)
	}
	// Another start has nothing to do any more.
	cursor := r.Cursor
	restarted(t, s, store)
	if _, now := store.Tree(); now != cursor {
		t.Fatal("saved twice")
	}
}

func TestABrowserTakesTheChanges(t *testing.T) {
	s, store, mux := fixture(t, script(t, `patch_note {"id":"Main.md","edits":[{"expectedText":"two","replacement":"three"}]}`))
	runEvents(t, mux, snapshot("open", "one two"))
	var saved ChangesSaved
	ask := func(q ChangesClaim) ChangesSaved {
		saved = ChangesSaved{}
		decode(t, call(t, mux, "POST", "/api/ai/runs/open/changes", q, 200), &saved)
		return saved
	}
	for range 2 { // as after a lost answer
		if !ask(ChangesClaim{By: "a"}).Taken {
			t.Fatal("not taken", saved)
		}
	}
	if ask(ChangesClaim{By: "b"}).Taken || ask(ChangesClaim{}).Taken || saved.Outcome != OutcomePending {
		t.Fatal("taken twice", saved)
	}
	call(t, mux, "PUT", "/api/ai/runs/open/outcome", EditOutcome{OutcomeApplied}, 200)
	if ask(ChangesClaim{Watching: true}).Outcome != OutcomeApplied {
		t.Fatal(saved)
	}
	if got := read(t, store, "Main.md").Text; got != "one two" {
		t.Fatal("the server saved it too:", got)
	}

	// A browser that shows another page by now lets the server do it.
	runEvents(t, mux, snapshot("left", "one two"))
	decode(t, call(t, mux, "POST", "/api/ai/runs/left/changes", ChangesClaim{}, 200), &saved)
	if saved.Taken || saved.Outcome != OutcomeApplied || read(t, store, "Main.md").Text != "one three" {
		t.Fatal(saved)
	}
	// What a browser took before the server stopped is not saved twice.
	runEvents(t, mux, snapshot("lost", "one two"))
	decode(t, call(t, mux, "POST", "/api/ai/runs/lost/changes", ChangesClaim{By: "a"}, 200), &saved)
	_, before := store.Tree()
	restarted(t, s, store)
	if _, after := store.Tree(); after != before {
		t.Fatal("saved twice")
	}
}

// A page can be closed at any moment after it took the changes. What it made by then is there under
// names of its own. Nothing may be lost, or made twice.
func TestAPageClosesWhileItMakesTheChanges(t *testing.T) {
	steps := []string{
		`patch_note {"id":"Main.md","edits":[{"expectedText":"two","replacement":"two and three"}]}`,
		`patch_note {"id":"Other.md","edits":[{"expectedText":"attached","replacement":"attached, and more"}]}`,
		`create_folder {"path":"Films"}`,
		`create_note {"path":"Films/Slow.md","text":"a film"}`,
		`move_entry {"id":"Extra.md","path":"Films/Extra.md"}`,
		`duplicate_file {"sourceId":"data.csv","path":"Films/data.csv"}`,
		`trash {"id":"old.csv"}`,
		`restore {"id":"lost"}`,
		`restore_version {"id":"two.csv","revision":1}`,
		`patch_note {"id":"data.csv","edits":[{"expectedText":"2","replacement":"3"}]}`,
		`guide {"topic":"comments"}`,
		`create_thread {"id":"Other.md","quote":"more","text":"Why?"}`,
	}
	// What the page stores for these, one after the other.
	page := []vault.Operation{
		{Kind: "edit", EntityID: "main", BaseText: new("one two"), Text: "one two and three"},
		{Kind: "edit", EntityID: "other", BaseText: new("not attached"), Text: "not attached, and more"},
		{Kind: "create", FileKind: vault.KindFolder, EntityID: "films", Path: "Films"},
		{Kind: "create", FileKind: vault.KindNote, EntityID: "slow", Path: "Films/Slow.md", Text: "a film"},
		{Kind: "move", EntityID: "extra", Path: "Films/Extra.md"},
		{Kind: "asset", EntityID: "copy", Path: "Films/data.csv", Data: []byte("a,b\n1,2\n")},
		{Kind: "trash", EntityID: "old"},
		{Kind: "restore", EntityID: "lost", Path: "lost.csv"},
		{Kind: "restore", EntityID: "two", RestoreRevision: 1},
		{Kind: "asset", EntityID: "data", Path: "data.csv", Data: []byte("a,b\n1,3\n")},
		{Kind: "thread", EntityID: "other"},
	}
	var whole map[string]string
	for made := range len(page) + 1 {
		t.Run(fmt.Sprintf("after %d of them", made), func(t *testing.T) {
			s, store, mux := fixture(t, script(t, steps...))
			addAsset(t, store, "data", "data.csv", []byte("a,b\n1,2\n"))
			addAsset(t, store, "old", "old.csv", []byte("x"))
			addAsset(t, store, "lost", "lost.csv", []byte("y"))
			addAsset(t, store, "two", "two.csv", []byte("first"))
			changedByOwner(t, store, vault.Operation{Kind: "trash", EntityID: "lost"})
			changedByOwner(t, store, vault.Operation{Kind: "asset", EntityID: "two", Path: "two.csv", Data: []byte("second")})
			_, final := runEvents(t, mux, snapshot("closed", "one two"))
			if final.Error != "" {
				t.Fatal(final.Error)
			}
			claimed(t, mux, "closed", ChangesClaim{By: "page"})
			for i, op := range page[:made] {
				if now, ok := store.Lookup(op.EntityID); ok {
					op.BaseRevision = now.Revision
				}
				if op.Kind == "thread" {
					op.Thread = final.Actions[len(final.Actions)-1].Thread
				}
				op.OpID, op.DeviceID, op.DeviceSequence, op.EditedAt = fmt.Sprintf("page-%d", i), "laptop", int64(i+1), time.Now()
				if _, err := store.Apply(op); err != nil {
					t.Fatal(i, err)
				}
			}
			if made%2 == 1 { // It can take a while until the owner opens that browser again.
				_, mux = restarted(t, s, store)
			}
			if got := claimed(t, mux, "closed", ChangesClaim{By: "page", Back: true, Begun: made > 0}); got != (ChangesSaved{Outcome: OutcomeApplied}) {
				t.Errorf("%+v", got)
			}
			all, tree := map[string]string{}, vaultTree(store)
			for _, e := range tree {
				all[fmt.Sprintf("%s (deleted: %t)", e.Path, e.Deleted)] = e.Hash
			}
			if whole == nil {
				whole = all
			}
			if len(all) != len(tree) || !maps.Equal(all, whole) {
				t.Errorf("got %v\nwant %v", all, whole)
			}
			if got := read(t, store, "Main.md").Text + "; " + read(t, store, "Other.md").Text; got != "one two and three; not attached, and more" {
				t.Errorf("%q", got)
			}
			if got := read(t, store, "Other.md").Threads; len(got) != 1 || len(got[0].Messages) != 1 || got[0].Status != vault.ThreadStatusOpen {
				t.Errorf("%+v", got)
			}
		})
	}
}

func vaultTree(store *vault.Store) []vault.Entry {
	tree, _ := store.Tree()
	return tree
}

func claimed(t *testing.T, mux http.Handler, run string, q ChangesClaim) (saved ChangesSaved) {
	t.Helper()
	decode(t, call(t, mux, "POST", "/api/ai/runs/"+run+"/changes", q, 200), &saved)
	return saved
}

func TestChangesThatAPageGivesBack(t *testing.T) {
	make := `create_note {"path":"New.md","text":"made"}`
	for name, one := range map[string]struct {
		before func(t *testing.T, s *Service, store *vault.Store)
		back   ChangesClaim
		want   ChangesSaved
		notes  []string
	}{
		"before it made any": {back: ChangesClaim{By: "page"}, want: ChangesSaved{Outcome: OutcomeApplied}, notes: []string{"made"}},
		// The note with the same name is not that of the page then.
		"before it made any, and the owner has such a note": {
			before: func(t *testing.T, _ *Service, store *vault.Store) {
				addNotes(t, store, map[string]string{"New.md": "mine"})
			},
			back: ChangesClaim{By: "page"}, want: ChangesSaved{Outcome: OutcomeApplied}, notes: []string{"mine", "made"},
		},
		"when another one has them": {back: ChangesClaim{By: "another"}, want: ChangesSaved{Outcome: OutcomePending}},
		"after a long time": {
			before: func(t *testing.T, s *Service, _ *vault.Store) {
				if _, err := s.db.Exec(`UPDATE ai_unsaved SET taken_at=?`, time.Now().Add(-keptTaken-time.Hour).UnixMilli()); err != nil {
					t.Fatal(err)
				}
			},
			back: ChangesClaim{By: "page"}, want: ChangesSaved{Outcome: OutcomePending},
		},
	} {
		t.Run(name, func(t *testing.T) {
			s, store, mux := fixture(t, script(t, make))
			runEvents(t, mux, snapshot("closed", "one two"))
			claimed(t, mux, "closed", ChangesClaim{By: "page"})
			if one.before != nil {
				one.before(t, s, store)
			}
			_, mux = restarted(t, s, store)
			one.back.Back = true
			if got := claimed(t, mux, "closed", one.back); got != one.want {
				t.Errorf("%+v", got)
			}
			var notes []string
			for _, e := range vaultTree(store) {
				if strings.HasPrefix(e.Path, "New") {
					notes = append(notes, read(t, store, e.Path).Text)
				}
			}
			slices.Sort(notes)
			slices.Sort(one.notes)
			if !slices.Equal(notes, one.notes) {
				t.Errorf("%q", notes)
			}
			if one.want.Outcome == OutcomeApplied && claimed(t, mux, "closed", ChangesClaim{By: "page"}).Taken {
				t.Error("the page would make them as well")
			}
		})
	}
}

func TestStopJustAfterTheEnd(t *testing.T) {
	s, store, mux := fixture(t, script(t, `patch_note {"id":"Main.md","edits":[{"expectedText":"two","replacement":"three"}]}`))
	runEvents(t, mux, snapshot("late", "one two"))
	call(t, mux, "DELETE", "/api/ai/runs/late", nil, 204)
	restarted(t, s, store)
	if got := outcomes(t, s, "late"); got != OutcomeSkipped || read(t, store, "Main.md").Text != "one two" {
		t.Fatal(got)
	}
}

func TestChangesThatDoNotFitAnyMore(t *testing.T) {
	s, store, mux := fixture(t, script(t,
		`create_note {"path":"New.md","text":"made"}`,
		`trash {"id":"Other.md"}`,
	))
	runEvents(t, mux, snapshot("late", "one two"))
	if _, err := store.Apply(vault.Operation{Kind: "edit", OpID: "mine", EntityID: "other", DeviceID: "test", DeviceSequence: 10, BaseRevision: 1, BaseText: new("not attached"), Text: "still needed"}); err != nil {
		t.Fatal(err)
	}
	var saved ChangesSaved
	decode(t, call(t, mux, "POST", "/api/ai/runs/late/changes", ChangesClaim{}, 200), &saved)
	if saved.Outcome != OutcomeSkipped || !strings.Contains(saved.Error, "Other.md changed") || read(t, store, "New.md").ID != "" || read(t, store, "Other.md").Text != "still needed" {
		t.Fatalf("%+v", saved)
	}
	if outcomes(t, s, "late") != OutcomeSkipped {
		t.Fatal("not in the history")
	}
	for name, claim := range map[string]ChangesClaim{"watching": {Watching: true}, "too late": {By: "phone"}, "in another note": {}} {
		var other ChangesSaved
		if decode(t, call(t, mux, "POST", "/api/ai/runs/late/changes", claim, 200), &other); other != saved {
			t.Errorf("a page that is %s gets %+v", name, other)
		}
	}
}

func TestAnAnswerToACommentWithoutABrowser(t *testing.T) {
	s, store, mux := fixture(t, script(t, `patch_note {"id":"Main.md","edits":[{"expectedText":"two","replacement":"two and a half"}]}`))
	s.takeTimeout = time.Millisecond
	thread := vault.Thread{ID: "talk", DocumentID: "main", BaseRevision: 1, From: 4, To: 7, Quote: "two", Prefix: "one ", Status: vault.ThreadStatusOpen,
		Messages: []vault.Message{{ID: "m", Author: "user", Text: "Add a half", At: time.Now().UTC()}}}
	if _, err := store.Apply(vault.Operation{Kind: "thread", OpID: "talk", EntityID: "main", DeviceID: "test", DeviceSequence: 10, BaseRevision: 1, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
	q := snapshot("reply", "one two")
	q.Prompt, q.ThreadID, q.Selection, q.BaseRevision = "Add a half", "talk", &Selection{From: 4, To: 7, Quote: "two"}, 2
	if _, final := runEvents(t, mux, q); final.Error != "" {
		t.Fatal(final.Error)
	}
	eventually(t, "no answer", func() bool { return len(read(t, store, "Main.md").Threads[0].Messages) == 2 })
	doc := read(t, store, "Main.md")
	got := doc.Threads[0]
	if doc.Text != "one two and a half" || got.Quote != "two and a half" || got.Status != vault.ThreadStatusOpen || got.Messages[1].ID != "reply-ai" || got.Messages[1].Text != "Done." {
		t.Fatalf("%q %+v", doc.Text, got)
	}
}

// The passage can be a part of what was changed, or not be there any more.
func TestACommentThatChangesMoreThanItsPassage(t *testing.T) {
	for name, step := range map[string]struct {
		text, quote string
		status      vault.ThreadStatus
	}{
		"around":    {"# Title\n\none two and a half\n", "two", vault.ThreadStatusOpen},
		"instead":   {"1 + 1", "1 + 1", vault.ThreadStatusOpen},
		"elsewhere": {"One: two", "two", vault.ThreadStatusOpen},
		"without":   {"one\n", "two", vault.ThreadStatusDetached},
	} {
		s, store, mux := fixture(t, script(t, fmt.Sprintf(`write_note {"id":"Main.md","text":%q}`, step.text), `patch_note {"id":"Other.md","edits":[{"expectedText":"not","replacement":"now"}]}`))
		s.takeTimeout = time.Millisecond
		comment(t, store, vault.Thread{ID: "talk", From: 4, To: 7, Quote: "two", Prefix: "one ", Messages: []vault.Message{{ID: "m", Author: "user", Text: "More"}}})
		q := snapshot("reply", "one two")
		q.Prompt, q.ThreadID, q.Selection, q.BaseRevision = "More", "talk", &Selection{From: 4, To: 7, Quote: "two"}, 2
		if _, final := runEvents(t, mux, q); final.Error != "" {
			t.Fatal(name, final.Error)
		}
		eventually(t, "no answer", func() bool { return len(read(t, store, "Main.md").Threads[0].Messages) == 2 })
		doc := read(t, store, "Main.md")
		got := doc.Threads[0]
		if doc.Text != step.text || got.Quote != step.quote || got.Status != step.status || step.status == vault.ThreadStatusOpen && doc.Text[got.From:got.To] != step.quote {
			t.Errorf("%s: %q %+v", name, doc.Text, got)
		}
		if other := read(t, store, "Other.md").Text; !strings.HasPrefix(other, "now") {
			t.Errorf("%s: %q", name, other)
		}
	}
}

func TestACanvasIsSavedWithoutABrowser(t *testing.T) {
	s, _, mux := fixture(t, script(t,
		`guide {"topic":"canvas"}`,
		`edit_canvas {"name":"Plan","add":[{"id":"a","kind":"rect","x":0,"y":0,"width":100,"height":50}]}`,
	))
	s.takeTimeout = time.Millisecond
	call(t, mux, "POST", "/api/ai/runs", snapshot("drawn", "one two"), 200)
	browse(t, s, mux, "drawn", func(c tools.CanvasCall) tools.CanvasResult {
		if !c.File {
			t.Error("the file is needed to save it")
		}
		return tools.CanvasResult{File: `{"type":"excalidraw","elements":[]}`}
	})
	final := followed(t, mux, "drawn")
	if final.Error != "" || len(final.Actions) != 1 {
		t.Fatalf("%+v", final)
	}
	eventually(t, "not saved", func() bool { return outcomes(t, s, "drawn") == OutcomeApplied })
	e, ok := s.at(final.Actions[0].Path)
	if data, err := s.contentOf(e, 0); !ok || err != nil || !strings.Contains(string(data), "excalidraw") {
		t.Fatal(string(data), err)
	}
}

// changedByOwner is an edit from another device while the assistant works.
func changedByOwner(t *testing.T, store *vault.Store, op vault.Operation) {
	t.Helper()
	op.OpID, op.DeviceID, op.DeviceSequence, op.BaseRevision, op.EditedAt = "owner-"+string(op.Kind), "phone", 10, 1, time.Now()
	if _, err := store.Apply(op); err != nil {
		t.Fatal(err)
	}
}

func TestTheOwnersNewerWordsStay(t *testing.T) {
	_, store, mux := fixture(t, script(t, `patch_note {"id":"Plan.md","edits":[{"expectedText":"one","replacement":"three"},{"expectedText":"four","replacement":"five"}]}`))
	addNotes(t, store, map[string]string{"Plan.md": "one two\n\nfour"})
	doc := read(t, store, "Plan.md")
	runEvents(t, mux, snapshot("late", "one two"))
	changedByOwner(t, store, vault.Operation{Kind: "edit", EntityID: doc.ID, BaseText: &doc.Text, Text: "One, as I checked, two\n\nfour"})
	call(t, mux, "POST", "/api/ai/runs/late/changes", ChangesClaim{}, 200)
	if got := read(t, store, "Plan.md").Text; got != "One, as I checked, two\n\nfive" {
		t.Errorf("%q", got)
	}
}

func TestTwoAnswersWriteAtTheEndOfANote(t *testing.T) {
	s, store, mux := fixture(t, script(t, `patch_note {"id":"Plan.md","edits":[{"expectedText":"end","replacement":"end\n\n# More\n\nWords of an answer."}]}`))
	addNotes(t, store, map[string]string{"Plan.md": "The end"})
	doc := read(t, store, "Plan.md")
	runEvents(t, mux, snapshot("second", "one two"))
	// Another answer has written there since this one began.
	changedByOwner(t, store, vault.Operation{Kind: "edit", EntityID: doc.ID, BaseText: &doc.Text, Text: "The end\n\n# Other\n\nWords of another."})
	call(t, mux, "POST", "/api/ai/runs/second/changes", ChangesClaim{}, 200)
	want := "The end\n\n# Other\n\nWords of another.\n\n# More\n\nWords of an answer."
	if got := read(t, store, "Plan.md").Text; got != want || outcomes(t, s, "second") != OutcomeApplied {
		t.Errorf("%q", got)
	}
}

func TestLinksOfANoteThatMoved(t *testing.T) {
	for name, one := range map[string]struct {
		steps []string
		move  bool
		path  string
	}{
		"by the owner":             {[]string{`attach_file {"id":"Main.md","fileId":"assets/map.csv"}`}, true, "Deep/er/Main.md"},
		"by the assistant, if new": {[]string{`create_note {"path":"Trips.md","text":"[map](assets/map.csv)"}`, `move_entry {"id":"Trips.md","path":"Deep/Trips.md"}`}, false, "Deep/Trips.md"},
	} {
		t.Run(name, func(t *testing.T) {
			_, store, mux := fixture(t, script(t, one.steps...))
			addAsset(t, store, "map", "assets/map.csv", []byte("a,b\n1,2\n"))
			if _, final := runEvents(t, mux, snapshot("moved", "one two")); final.Error != "" {
				t.Fatal(final.Error)
			}
			if one.move {
				changedByOwner(t, store, vault.Operation{Kind: "move", EntityID: "main", Path: one.path})
			}
			call(t, mux, "POST", "/api/ai/runs/moved/changes", ChangesClaim{}, 200)
			if doc := read(t, store, one.path); len(store.Links(doc.ID).Outbound) != 1 {
				t.Errorf("the link leads nowhere: %q", doc.Text)
			}
		})
	}
}

// brokenVault can't write when apply fails.
type brokenVault struct {
	keeper
	apply func() error
}

func (b brokenVault) Apply(op vault.Operation) (vault.Receipt, error) {
	if err := b.apply(); err != nil {
		return vault.Receipt{}, err
	}
	return b.keeper.Apply(op)
}

func TestChangesWaitUntilTheyCanBeWritten(t *testing.T) {
	s, store, mux := fixture(t, script(t, `patch_note {"id":"Other.md","edits":[{"expectedText":"not","replacement":"never"}]}`))
	s.vault = brokenVault{s.vault, func() error { return errors.New("no space left on device") }}
	runEvents(t, mux, snapshot("full", "one two"))
	var saved ChangesSaved
	decode(t, call(t, mux, "POST", "/api/ai/runs/full/changes", ChangesClaim{}, 200), &saved)
	if saved.Outcome != OutcomePending || !strings.Contains(saved.Error, "Other.md could not be saved") {
		t.Errorf("%+v", saved)
	}
	restarted(t, s, store)
	if got := read(t, store, "Other.md").Text; got != "never attached" || outcomes(t, s, "full") != OutcomeApplied {
		t.Errorf("%s: %q", outcomes(t, s, "full"), got)
	}
}

func TestNobodyMakesChangesThatTheServerHasBegunToSave(t *testing.T) {
	for name, one := range map[string]struct {
		end     func(t *testing.T, s *Service, store *vault.Store, mux http.Handler) *Service
		outcome Outcome
		second  string
	}{
		"goes on after a restart": {func(t *testing.T, s *Service, store *vault.Store, _ http.Handler) *Service {
			next, _ := restarted(t, s, store)
			return next
		}, OutcomeApplied, "b"},
		"stopped": {func(t *testing.T, s *Service, _ *vault.Store, mux http.Handler) *Service {
			call(t, mux, "DELETE", "/api/ai/runs/half", nil, 204)
			return s
		}, OutcomePartial, ""},
	} {
		t.Run(name, func(t *testing.T) {
			s, store, mux := fixture(t, script(t, `create_note {"path":"A.md","text":"a"}`, `create_note {"path":"B.md","text":"b"}`))
			full := false
			s.vault = brokenVault{s.vault, func() error {
				if full {
					return errors.New("no space left on device")
				}
				full = true
				return nil
			}}
			runEvents(t, mux, snapshot("half", "one two"))
			call(t, mux, "POST", "/api/ai/runs/half/changes", ChangesClaim{}, 200)
			var late ChangesSaved
			decode(t, call(t, mux, "POST", "/api/ai/runs/half/changes", ChangesClaim{By: "phone"}, 200), &late)
			if late.Taken || late.Outcome != OutcomePending || !strings.Contains(late.Error, "B.md could not be saved") {
				t.Errorf("a browser would make A.md again: %+v", late)
			}
			s = one.end(t, s, store, mux)
			if got := outcomes(t, s, "half"); got != one.outcome || read(t, store, "A.md").Text != "a" || read(t, store, "B.md").Text != one.second {
				t.Errorf("%s: %q", got, read(t, store, "B.md").Text)
			}
		})
	}
}

// A mistake in the changes of one answer must not keep the owner from their notes.
func TestFolioStartsWithChangesThatCannotBeSaved(t *testing.T) {
	s, store, mux := fixture(t, script(t, `patch_note {"id":"Other.md","edits":[{"expectedText":"not","replacement":"never"}]}`))
	runEvents(t, mux, snapshot("bad", "one two"))
	s.Close()
	next, err := New(settingsFor(s.Config().Endpoint), store)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(next.Close)
	next.vault = brokenVault{next.vault, func() error { panic("a mistake") }}
	if err := next.Resume(); err != nil || panics.Swap(0) != 1 {
		t.Errorf("Folio does not start: %v", err)
	}
}

func TestChangesAreSavedAlsoWhenSomebodyAskedTooEarly(t *testing.T) {
	change := make(chan struct{})
	made := script(t, `create_note {"path":"New.md","text":"made"}`)
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		<-change
		made(w, r, in)
	})
	s.takeTimeout = 10 * time.Millisecond
	call(t, mux, "POST", "/api/ai/runs", snapshot("early", "one two"), 200)
	call(t, mux, "POST", "/api/ai/runs/early/changes", ChangesClaim{}, 200)
	close(change)
	followed(t, mux, "early")
	eventually(t, "not saved", func() bool { return read(t, store, "New.md").Text == "made" })
}

func TestStopWhileTheAnswerIsSaved(t *testing.T) {
	asked, answer := make(chan struct{}), make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Messages) == 2 {
			sendTool(w, "1", "create_note", `{"path":"New.md","text":"made"}`)
			return
		}
		close(asked)
		<-answer
		sendChunks(w, "Made it.")
	})
	s.takeTimeout = 10 * time.Millisecond
	call(t, mux, "POST", "/api/ai/runs", snapshot("late", "one two"), 200)
	<-asked
	// Something else writes just then, such as a sync.
	writer, err := store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := writer.Exec(`INSERT INTO ai_completed(request_id) VALUES ('other')`); err != nil {
		t.Fatal(err)
	}
	close(answer)
	time.Sleep(200 * time.Millisecond)
	call(t, mux, "DELETE", "/api/ai/runs/late", nil, 204)
	if err := writer.Commit(); err != nil {
		t.Fatal(err)
	}
	followed(t, mux, "late")
	s.workers.Wait()
	if made := read(t, store, "New.md"); made.Text != "" {
		t.Errorf("stopped, but the note is there: %q", made.Text)
	}
}
