package ai

import (
	"encoding/json/v2"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestControlAppOpensNoteAndJumps(t *testing.T) {
	rounds := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		rounds++
		sendTool(w, "open", "control_app", `{"id":"Recipes/Pancakes.md","heading":"toppings","finalReply":"Opened [Pancakes](/Recipes/Pancakes.md)."}`)
	})
	addNotes(t, store, map[string]string{
		"Recipes/Pancakes.md": "# Pancakes\n\nMix flour and eggs.\n\n## Toppings\n\nMaple syrup and berries.\n",
	})
	pancakes, ok := s.at("Recipes/Pancakes.md")
	if !ok {
		t.Fatal("missing note")
	}
	q := snapshot("open-pancakes", "one two")
	q.ConversationID = "chat"
	_, done := runEvents(t, mux, q)
	if done.Error != "" || rounds != 1 || done.Reply != "Opened [Pancakes](/Recipes/Pancakes.md)." {
		t.Fatalf("rounds=%d done=%+v", rounds, done)
	}
	if len(done.Edits) != 0 || len(done.Actions) != 0 {
		t.Fatalf("unexpected vault changes: edits=%+v actions=%+v", done.Edits, done.Actions)
	}
	want := []UIAction{{EntryID: pancakes.ID, Path: "Recipes/Pancakes.md", Heading: "Toppings"}}
	if !reflect.DeepEqual(done.UI, want) {
		t.Fatalf("got UI %+v, want %+v", done.UI, want)
	}
	// UI actions leave nothing in ai_unsaved, so the reply stays intact if no browser claims.
	var unsaved int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM ai_unsaved WHERE request_id=?`, q.ID).Scan(&unsaved); err != nil || unsaved != 0 {
		t.Fatalf("ai_unsaved count=%d err=%v", unsaved, err)
	}
	wantAct := Activity{Kind: ActivityKindApp, Text: "Opened", Path: "Recipes/Pancakes.md", Note: "#Toppings"}
	if len(done.Activity) != 1 || !reflect.DeepEqual(done.Activity[0], wantAct) {
		t.Fatalf("got activity %+v, want %+v", done.Activity, wantAct)
	}
}

func TestControlAppLineQuoteCommentAndBlock(t *testing.T) {
	s, store, _ := fixture(t, nil)
	const body = "# Recipe\nLine two ^step-2\nAdd “maple syrup” slowly.\n"
	thread := vault.Thread{
		ID: "t1", DocumentID: "main", From: 9, To: 17, Quote: "Line two",
		Status: vault.ThreadStatusOpen, Messages: []vault.Message{{ID: "m1", Author: "user", Text: "Note"}},
	}
	if _, err := store.Apply(vault.Operation{Kind: vault.OpKindEdit, EntityID: "main", OpID: "e1", DeviceID: "d", DeviceSequence: 2, BaseRevision: 1, BaseText: new("one two"), Text: body}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Apply(vault.Operation{Kind: vault.OpKindThread, EntityID: "main", OpID: "e2", DeviceID: "d", DeviceSequence: 3, BaseRevision: 2, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
	q := snapshot("jumps", body)
	q.BaseRevision = 3
	w := prepared(t, s, q)

	// Block anchor, line, smart-quote match, and comment all default to the open note.
	for _, args := range []string{
		`{"heading":"^step-2"}`,
		`{"line":2}`,
		`{"quote":"Add \"maple syrup\""}`,
		`{"comment":"t1"}`,
	} {
		if res := use(t, w, "control_app", args); strings.Contains(res, `"code"`) {
			t.Fatalf("%s failed: %s", args, res)
		}
	}
	got := w.uiActions()
	if len(got) != 4 {
		t.Fatalf("got %d actions: %+v", len(got), got)
	}
	if got[0].Heading != "^step-2" || got[1].Line != 2 || got[2].Quote != "Add “maple syrup”" || got[2].From == nil || got[2].To == nil || got[3].Comment != "t1" {
		t.Fatalf("unexpected actions: %+v", got)
	}
}

// Which heading of a note the browser goes to.
func TestControlAppFindsTheHeadingThatIsMeant(t *testing.T) {
	const note = "# План 2024\r\n\r\nA step ^step-1\r\n\r\n# Отчёт 2024\r\n\r\n## What's **new**\r\n\r\n## What's **new**\r\n"
	for want, anchor := range map[string]string{
		"Отчёт 2024":    "Отчёт 2024",
		"## план 2024":  "План 2024",
		"#отчёт-2024":   "Отчёт 2024",
		"What's new":    "What's **new**",
		"whats-new":     "What's **new**",
		"#whats-new-1":  "whats-new-1",
		"^step-1":       "^step-1",
		"what’s   new ": "What's **new**",
	} {
		if got, err := matchHeading(note, want, "Plan.md"); err != nil || got != anchor {
			t.Errorf("%q: got %q %v, want %q", want, got, err, anchor)
		}
	}
	for _, want := range []string{"2024", "Проект 2024", "^step"} {
		if got, err := matchHeading(note, want, "Plan.md"); err == nil {
			t.Errorf("%q: got %q, want nothing", want, got)
		}
	}
}

func TestControlAppStagedCreateMoveAndTrash(t *testing.T) {
	s, _, _ := fixture(t, nil)
	w := prepared(t, s, snapshot("staged", "one two"))

	if res := use(t, w, "create_note", `{"path":"Draft.md","text":"# Draft\n\n## Next\nHello"}`); strings.Contains(res, `"code"`) {
		t.Fatal(res)
	}
	if res := use(t, w, "control_app", `{"id":"Draft.md","heading":"Next"}`); strings.Contains(res, `"code"`) {
		t.Fatal(res)
	}
	// Moving Draft.md updates the queued UIAction's Path.
	if res := use(t, w, "move_entry", `{"id":"Draft.md","path":"Final.md"}`); strings.Contains(res, `"code"`) {
		t.Fatal(res)
	}
	got := w.uiActions()
	if len(got) != 1 || got[0].EntryID != "" || got[0].Path != "Final.md" || got[0].Heading != "Next" {
		t.Fatalf("got %+v", got)
	}
	// Trashing the target later in the same run drops the stale open action.
	if res := use(t, w, "trash", `{"id":"Final.md"}`); strings.Contains(res, `"code"`) {
		t.Fatal(res)
	}
	if got := w.uiActions(); len(got) != 0 {
		t.Fatalf("expected trashed target to be dropped, got %+v", got)
	}
}

func TestControlAppAssetsFoldersChatsDialogsAndPrefs(t *testing.T) {
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		sendChunks(w, "Earlier reply.")
	})
	addNotes(t, store, map[string]string{"Trips/Rome.md": "Rome"})
	addAsset(t, store, "lease", "Docs/Lease.pdf", []byte("%PDF-1.4"))
	// Seed an earlier chat so control_app can look it up and open it.
	seed := inOwnChat("seed-run", "slow-films", "Slow films list")
	if _, e := runEvents(t, mux, seed); e.Error != "" {
		t.Fatal(e.Error)
	}

	w := prepared(t, s, snapshot("all", "one two"))
	w.findChat = s.findChat

	for _, args := range []string{
		`{"id":"Docs/Lease.pdf","page":4,"quote":"deposit"}`,
		`{"id":"Trips"}`,
		`{"chat":"/chat/slow-films"}`,
		`{"chat":"new"}`,
		`{"dialog":"settings","section":"Models"}`,
		`{"dialog":"search","section":"#recipes"}`,
		`{"dialog":"trash"}`,
		`{"dialog":"tasks"}`,
		`{"dialog":"skills"}`,
		`{"dialog":"none"}`,
		`{"theme":"dark","fontSize":16,"contentWidth":"wide","source":true,"sidebar":false,"outline":true,"panel":"backlinks","chatPlace":"beside","revealMarkup":true,"invisibles":false,"spelling":false}`,
		`{"find":"two","exportPdf":true}`,
	} {
		if res := use(t, w, "control_app", args); strings.Contains(res, `"code"`) {
			t.Fatalf("%s failed: %s", args, res)
		}
	}
	actions := w.uiActions()
	if len(actions) != 12 {
		t.Fatalf("got %d actions: %+v", len(actions), actions)
	}
	if actions[0].EntryID != "lease" || actions[0].Page != 4 || actions[0].Quote != "deposit" {
		t.Errorf("asset action: %+v", actions[0])
	}
	if !actions[1].Folder || actions[1].Path != "Trips" {
		t.Errorf("folder action: %+v", actions[1])
	}
	if actions[2].Chat != "slow-films" || actions[3].Chat != "new" {
		t.Errorf("chat actions: %+v %+v", actions[2], actions[3])
	}
	if actions[4].Dialog != "settings" || actions[4].Section != "Models" {
		t.Errorf("settings dialog: %+v", actions[4])
	}
	if actions[5].Dialog != "search" || actions[5].Section != "#recipes" {
		t.Errorf("search dialog: %+v", actions[5])
	}
	if actions[7].Dialog != "tasks" || actions[8].Dialog != "skills" {
		t.Errorf("lists: %+v %+v", actions[7], actions[8])
	}
	if actions[10].Theme != "dark" || actions[10].FontSize == nil || *actions[10].FontSize != 16 || actions[10].ContentWidth != "wide" || !*actions[10].Source || *actions[10].Sidebar || !*actions[10].Outline || actions[10].Panel != "backlinks" || actions[10].ChatPlace != "beside" {
		t.Errorf("prefs/layout action: %+v", actions[10])
	}
	if actions[11].Find == nil || *actions[11].Find != "two" || !actions[11].ExportPDF {
		t.Errorf("trigger action: %+v", actions[11])
	}
}

func TestControlAppValidationAndBoundaries(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addNotes(t, store, map[string]string{"Folder/Note.md": "# One\nTwo"})
	addAsset(t, store, "doc", "Doc.pdf", []byte("%PDF-1.4"))

	// Chat without an open note.
	w := prepared(t, s, inOwnChat("own", "c1", "Open something"))
	w.findChat = s.findChat

	bad := []struct{ args, want string }{
		{`{}`, "Give at least one action"},
		{`{"id":"Folder/Note.md","chat":"new"}`, "either id or chat"},
		{`{"section":"Models"}`, "section only applies"},
		{`{"dialog":"trash","section":"Models"}`, "section only applies"},
		{`{"fontSize":10}`, "between 12 and 24"},
		{`{"from":1}`, "from requires quote"},
		{`{"heading":"One"}`, "No note or file is open"},
		{`{"find":"x"}`, "No note or file is open"},
		{`{"panel":"backlinks"}`, "Open a note first"},
		{`{"exportPdf":true}`, "No note or file is open"},
		{`{"id":"Folder/Note.md","heading":"Missing"}`, "There is no heading Missing"},
		{`{"id":"Folder/Note.md","line":99}`, "only 2 lines"},
		{`{"id":"Folder/Note.md","heading":"One","line":1}`, "at most one of heading"},
		{`{"id":"Folder/Note.md","page":2}`, "only apply to files"},
		{`{"id":"Folder/Note.md","comment":"missing"}`, "There is no comment missing"},
		{`{"id":"Doc.pdf","heading":"One"}`, "only apply to notes"},
		{`{"id":"Doc.pdf","exportPdf":true}`, "Only notes can be exported"},
		{`{"id":"Folder","exportPdf":true}`, "only be revealed"},
		{`{"chat":"nonexistent"}`, "There is no such chat"},
	}
	for _, tc := range bad {
		var problem struct{ Code, Message string }
		res := use(t, w, "control_app", tc.args)
		if json.Unmarshal([]byte(res), &problem, json.MatchCaseInsensitiveNames(true)) != nil || !strings.Contains(problem.Message, tc.want) {
			t.Errorf("%s: got %s, want %q", tc.args, res, tc.want)
		}
	}
	if len(w.uiActions()) != 0 {
		t.Errorf("invalid calls recorded UI actions: %+v", w.uiActions())
	}

	// Helpers do not get control_app, and scheduled tasks do not get control_app.
	if helperTool(controlApp) {
		t.Error("helpers must not have control_app")
	}
	if taskTool(controlApp) {
		t.Error("scheduled tasks must not have control_app")
	}
	// Image comments do not get control_app.
	imgWork := prepared(t, s, snapshot("img", "one two"))
	imgWork.about = &subject{}
	if _, ok := imgWork.tool(controlApp.Name); ok {
		t.Error("image comment should not offer control_app")
	}
}

func TestControlAppReplaysAcrossRestart(t *testing.T) {
	waiting := make(chan struct{})
	round := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		round++
		switch round {
		case 1:
			sendTool(w, "open", "control_app", `{"id":"Main.md","theme":"dark"}`)
		case 2:
			close(waiting)
			<-r.Context().Done()
		default:
			sendChunks(w, "Done.")
		}
	})
	q := snapshot("restart-ui", "one two")
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	final := followed(t, fresh, q.ID)
	if final.Error != "" || final.Reply != "Done." {
		t.Fatalf("%+v", final)
	}
	want := []UIAction{{EntryID: "main", Path: "Main.md", Theme: "dark"}}
	if !reflect.DeepEqual(final.UI, want) {
		t.Fatalf("after restart got UI %+v, want %+v", final.UI, want)
	}
}
