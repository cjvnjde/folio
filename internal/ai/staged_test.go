package ai

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"folio/internal/vault"
)

// summed are the actions of a run in short, such as "move A.md > B.md" or
// "restore A.csv #a @1" for its first version.
func summed(actions []VaultAction) string {
	var out []string
	for _, a := range actions {
		text := string(a.Kind) + " " + a.Path
		if a.To != "" {
			text += " > " + a.To
		}
		if a.Entry != nil {
			text += " #" + a.Entry.ID
		}
		if a.Revision > 0 {
			text += fmt.Sprintf(" @%d", a.Revision)
		}
		if a.Text != nil {
			text += " " + *a.Text
		}
		if a.Thread != nil {
			text += " " + string(a.Thread.Status)
			for _, m := range a.Thread.Messages {
				text += " " + m.Author + ":" + m.Text
			}
		}
		for _, e := range a.Edits {
			text += " " + e.Expected + "=" + e.Replacement
		}
		out = append(out, text)
	}
	return strings.Join(out, "\n")
}

func TestChangesAreForTheBrowser(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Instruction == "follow up" {
			said := in.said()
			if !strings.HasSuffix(said, "assistant Changes skipped. Nothing was applied.") || !strings.Contains(said, "not attached") || !strings.Contains(said, "move_entry") {
				t.Errorf("wrong history: %s", said)
			}
			sendChunks(w, "ok")
			return
		}
		last := in.Messages[len(in.Messages)-1].Content
		switch len(in.Messages) {
		case 2:
			sendTool(w, "find", "search", `{"query":"not attached"}`)
		case 4:
			if !strings.Contains(last, "Other.md") {
				t.Error(last)
			}
			sendTool(w, "read", "read", `{"id":"Other.md"}`)
		case 6:
			if !strings.Contains(last, "not attached") {
				t.Error(last)
			}
			sendTool(w, "edit", "patch_note", `{"id":"Other.md","edits":[{"expectedText":"attached","replacement":"here"}]}`)
		case 8:
			sendTool(w, "new", "create_note", `{"path":"Folder/New.md","text":"new"}`)
		case 10:
			sendTool(w, "finish", "move_entry", `{"id":"Other.md","path":"Folder/Moved.md","finalReply":"Updated files"}`)
		default:
			t.Error("unexpected round")
		}
	})
	q := snapshot("plan", "one two")
	q.ConversationID = "conversation"
	_, done := runEvents(t, mux, q)
	const want = "edit Other.md #other attached=here\ncreate_note Folder/New.md new\nmove Other.md > Folder/Moved.md #other"
	if done.Error != "" || summed(done.Actions) != want || done.Actions[0].Edits[0].From != 4 {
		t.Fatalf("%+v\n%s", done, summed(done.Actions))
	}
	if doc, _ := store.Read("other"); doc.Text != "not attached" || doc.Path != "Other.md" {
		t.Fatal("the server made the changes")
	}
	get := func() string { return string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)) }
	if !strings.Contains(get(), "unconfirmed") || strings.Contains(get(), "Updated files") {
		t.Fatal(get())
	}
	path := "/api/ai/runs/plan/outcome"
	for _, tc := range []struct {
		label string
		want  int
	}{{"bad", 400}, {"skipped", 200}, {"skipped", 200}, {"applied", 409}} {
		call(t, mux, "PUT", path, map[string]string{"outcome": tc.label}, tc.want)
	}
	if !strings.Contains(get(), "skipped") || strings.Contains(get(), "Updated files") {
		t.Fatal(get())
	}
	q.ID, q.Prompt = "follow", "follow up"
	if _, done = runEvents(t, mux, q); done.Reply != "ok" {
		t.Fatal(done)
	}
}

// "What changed today" needs no history when the list says it, in the time of the owner.
func TestListSaysWhenEachNoteWasEdited(t *testing.T) {
	s, store, _ := fixture(t, nil)
	edited := time.Date(2026, 3, 1, 23, 30, 0, 0, time.UTC)
	for i, op := range []vault.Operation{
		{Kind: "create", EntityID: "folder", Path: "Trips", FileKind: "folder"},
		{Kind: "create", EntityID: "note", Path: "Trips/Porto.md", Text: "Porto"},
	} {
		op.OpID, op.DeviceID, op.DeviceSequence, op.EditedAt = op.EntityID, "test", int64(i+1), edited
		if _, err := store.Apply(op); err != nil {
			t.Fatal(err)
		}
	}
	w := prepared(t, s, snapshot("list", "one two"))
	w.now = edited.In(time.FixedZone("", 2*60*60))
	if got := use(t, w, "list", `{"folder":"Trips"}`); !strings.Contains(got, `"edited":"2026-03-02 01:30"`) || strings.Count(got, "edited") != 1 {
		t.Error(got)
	}
}

// A run sees the vault as if its changes were made already.
func TestLaterCallsSeeEarlierChanges(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addNotes(t, store, map[string]string{"Trips/Porto.md": "Porto #trip", "Trips/Alps.md": "Alps", "Old/Gone.md": "gone"})
	addAsset(t, store, "cat", "cat.png", samplePNG)
	if _, err := store.Apply(vault.Operation{Kind: "trash", OpID: "trash", EntityID: "Old-Gone-md", DeviceID: "test", DeviceSequence: 9, BaseRevision: 1}); err != nil {
		t.Fatal(err)
	}
	w := prepared(t, s, snapshot("steps", "one two"))
	for _, step := range []struct{ tool, args, want string }{
		{"move_entry", `{"id":"Trips","path":"Archive/Trips"}`, `{"path":"Archive/Trips"}`},
		{"read", `{"id":"Trips/Porto.md"}`, "not_found"},
		{"read", `{"id":"Archive/Trips/Porto.md"}`, "Porto #trip"},
		{"search", `{"query":"Alps","folder":"Archive"}`, "Archive/Trips/Alps.md"},
		{"create_note", `{"path":"Archive/Trips/Porto.md","text":""}`, `"exists"`},
		{"create_folder", `{"path":"Archive"}`, `"exists"`},
		{"create_note", `{"path":"Porto.md/In.md","text":""}`, `"path":"Porto.md/In.md"`},
		{"create_note", `{"path":"Extra.md/In.md","text":""}`, "Extra.md is not a folder"},
		{"move_entry", `{"id":"Archive","path":"Archive/In"}`, "inside itself"},
		{"move_entry", `{"id":"cat.png","path":"cat.md"}`, "ends in .md"},
		{"create_note", `{"path":"../x.md","text":""}`, "invalid_destination"},
		// A new note takes its edits along.
		{"create_note", `{"path":"Plan.md","text":"first"}`, `"path":"Plan.md"`},
		{"patch_note", `{"id":"Plan.md","edits":[{"expectedText":"first","replacement":"second"}]}`, `"path":"Plan.md"`},
		{"move_entry", `{"id":"Plan.md","path":"Archive/Plan.md"}`, `{"path":"Archive/Plan.md"}`},
		{"read", `{"id":"Archive/Plan.md"}`, "second"},
		// One that nobody has seen is just not made.
		{"create_note", `{"path":"Draft.md","text":""}`, `"path":"Draft.md"`},
		{"trash", `{"id":"Draft.md"}`, `{"path":"Draft.md"}`},
		{"read", `{"id":"Draft.md"}`, "not_found"},
		{"trash", `{"id":"Extra.md"}`, `{"path":"Extra.md"}`},
		{"list", `{}`, "Other.md"},
		{"restore", `{"id":"Old-Gone-md"}`, `{"path":"Old/Gone.md"}`},
		{"read", `{"id":"Old/Gone.md"}`, `"text":"gone"`},
		{"duplicate_file", `{"path":"Archive/cat.png","sourceId":"cat.png"}`, `{"path":"Archive/cat.png"}`},
		{"duplicate_file", `{"path":"Copy.md","sourceId":"Archive/Trips/Alps.md"}`, `{"path":"Copy.md"}`},
	} {
		if got := use(t, w, step.tool, step.args); !strings.Contains(got, step.want) {
			t.Errorf("%s %s: %s", step.tool, step.args, got)
		}
	}
	if got := use(t, w, "list", `{}`); strings.Contains(got, "Extra.md\"") || strings.Contains(got, "Draft") {
		t.Error(got)
	}
	const want = `move Trips > Archive/Trips #folder
create_note Porto.md/In.md` + " " + `
create_note Archive/Plan.md second
trash Extra.md #extra
restore Old/Gone.md #Old-Gone-md
copy Archive/cat.png #cat
create_note Copy.md Alps`
	_, actions := w.proposal()
	folder, _ := s.docs.Lookup(actions[0].Entry.ID)
	if got := strings.Replace(summed(actions), folder.ID, "folder", 1); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

func TestEditsStayInTheSelection(t *testing.T) {
	s, _, _ := fixture(t, nil)
	q := snapshot("selection", "one two one")
	q.Selection = &Selection{From: 4, To: 7, Quote: "two"}
	w := prepared(t, s, q)
	for _, step := range []struct{ tool, args, want string }{
		{"patch_note", `{"id":"Main.md","edits":[{"expectedText":"two one","replacement":"x"}]}`, "out_of_scope"},
		{"patch_note", `{"id":"Main.md","edits":[{"expectedText":"one","replacement":"x"}]}`, "out_of_scope"},
		{"write_note", `{"id":"Main.md","text":"x"}`, "out_of_scope"},
		{"patch_note", `{"id":"Main.md","edits":[{"expectedText":"two","replacement":"2, 2"}]}`, `"path":"Main.md"`},
		{"patch_note", `{"id":"Main.md","edits":[{"expectedText":"2, ","replacement":"two "}]}`, `"path":"Main.md"`},
		// The rest of the vault has nothing to do with a selection.
		{"write_note", `{"id":"Other.md","text":"not here"}`, `"path":"Other.md"`},
	} {
		if got := use(t, w, step.tool, step.args); !strings.Contains(got, step.want) {
			t.Errorf("%s %s: %s", step.tool, step.args, got)
		}
	}
	edits, actions := w.proposal()
	if len(edits) != 1 || edits[0] != (ProposedEdit{From: 4, To: 7, Expected: "two", Replacement: "two 2"}) || summed(actions) != "edit Other.md #other attached=here" {
		t.Errorf("%+v %s", edits, summed(actions))
	}
}

func TestAnOlderVersionIsAnEdit(t *testing.T) {
	s, store, _ := fixture(t, nil)
	if _, err := store.Apply(vault.Operation{Kind: "edit", OpID: "newer", EntityID: "other", DeviceID: "test", DeviceSequence: 9, BaseRevision: 1, BaseText: new("not attached"), Text: "not there"}); err != nil {
		t.Fatal(err)
	}
	w := prepared(t, s, snapshot("version", "one two"))
	use(t, w, "restore_version", `{"id":"Other.md","revision":1}`)
	if _, actions := w.proposal(); summed(actions) != "edit Other.md #other there=attached" || actions[0].Entry.Revision != 2 {
		t.Error(summed(actions))
	}
}

func TestLayoutEdits(t *testing.T) {
	s, _, _ := fixture(t, nil)
	const text = "😃\r\n| Name | Price |\r\n| --- | --- |\r\n| Cup | 5 |\n\nName"
	const place = `{"id":"Main.md","expectedText":"| Name",`
	size := func(args string) (string, []ProposedEdit) {
		w := prepared(t, s, snapshot("size", text))
		got := use(t, w, "resize_block", place+args+`}`)
		edits, _ := w.proposal()
		return got, edits
	}
	if got, edits := size(`"heightScale":1.25,"equalColumns":true`); len(edits) != 1 || !edits[0].Layout.EqualColumns || edits[0].From != 4 || edits[0].Replacement != "| Name" || edits[0].Size == nil {
		t.Errorf("%s %+v", got, edits)
	}
	for _, args := range []string{`"widthScale":null`, `"fullWidth":true,"widthScale":1.1`, `"fullWidth":true,"width":400`, `"reset":true,"width":120`, `"height":999999`, `"heightScale":-1`, `"columnWidths":[12,88]`, `"style":"foo"`} {
		if got, edits := size(args); len(edits) != 0 || !strings.Contains(got, "invalid_arguments") {
			t.Errorf("accepted %s: %s", args, got)
		}
	}
}

// The range of a size is one in the text with all edits, whichever came first.
func TestSizesFollowTheText(t *testing.T) {
	s, _, _ := fixture(t, nil)
	const text = "😃 Fox\r\n\r\n![[fox.png]]\r\n\r\nEnd"
	const size = `resize_block {"id":"Main.md","expectedText":"![[fox.png]]","width":300}`
	patch := func(old, replacement string) string {
		return fmt.Sprintf(`patch_note {"id":"Main.md","edits":[{"expectedText":%q,"replacement":%q}]}`, old, replacement)
	}
	for name, test := range map[string]struct {
		calls []string
		block string // that gets the size, or none
	}{
		"text first":                  {[]string{patch("Fox", "A red 🦊"), size}, "![[fox.png]]"},
		"size first":                  {[]string{size, patch("Fox", "A red 🦊")}, "![[fox.png]]"},
		"below":                       {[]string{size, patch("End", "The end")}, "![[fox.png]]"},
		"right above":                 {[]string{size, patch("![[", "New\n\n![[")}, "![[fox.png]]"},
		"another picture":             {[]string{size, patch("fox.png", "wolf.png")}, "![[wolf.png]]"},
		"a new picture":               {[]string{patch("End", "![[owl.png]]"), `resize_block {"id":"Main.md","expectedText":"![[owl.png]]","width":300}`}, "![[owl.png]]"},
		"in a paragraph that changed": {[]string{size, patch("Fox\r\n\r\n![[fox.png]]\r\n\r\nEnd", "Ox\r\n\r\nNew\r\n\r\n![[fox.png]]")}, "![[fox.png]]"},
		"gone":                        {[]string{size, patch("![[fox.png]]", "")}, ""},
		"gone with others":            {[]string{size, patch("Fox\r\n\r\n![[fox.png]]", "Ox")}, ""},
	} {
		w := prepared(t, s, snapshot("both", text))
		var got string
		for _, call := range test.calls {
			tool, args, _ := strings.Cut(call, " ")
			if got = use(t, w, tool, args); strings.Contains(got, `"error"`) {
				t.Fatal(name, got)
			}
		}
		if dropped := strings.Contains(got, "sizeDropped"); dropped != (test.block == "") {
			t.Error(name, got)
		}
		edits, _ := w.proposal()
		sized := slices.DeleteFunc(slices.Clone(edits), func(e ProposedEdit) bool { return e.Layout == nil })
		if len(edits) == len(sized) {
			t.Error(name, "lost the text", edits)
		}
		if test.block == "" {
			if len(sized) != 0 {
				t.Errorf("%s: %+v", name, sized)
			}
			continue
		}
		now := utf16.Encode([]rune(w.drafts["main"].Text))
		if len(sized) != 1 || sized[0].Expected != test.block || sized[0].Layout.Width != 300 || string(utf16.Decode(now[sized[0].From:sized[0].To])) != test.block {
			t.Errorf("%s: %+v", name, sized)
		}
	}
}

// Without an open page both the text and the block sizes are saved on the server.
func TestSizesAreSavedOnTheServer(t *testing.T) {
	step := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
		if step++; step == 1 {
			sendTool(w, "edit", "patch_note", `{"id":"Main.md","edits":[{"expectedText":"two","replacement":"![[fox.png]]"}]}`)
			return
		}
		sendTool(w, "size", "resize_block", `{"id":"Main.md","expectedText":"![[fox.png]]","width":300,"finalReply":"Done"}`)
	})
	if _, final := runEvents(t, mux, snapshot("both", "one two")); len(final.Edits) != 2 || final.Edits[0].Replacement != "![[fox.png]]" || final.Edits[1].Layout == nil {
		t.Fatalf("%+v", final)
	}
	saved, err := s.saveChanges("both")
	if err != nil || saved.Outcome != OutcomeApplied || saved.Error != "" {
		t.Errorf("%+v %v", saved, err)
	}
	if text := read(t, store, "Main.md").Text; text != "one ![[fox.png]]" {
		t.Error(text)
	}
	sizes, err := store.EntrySizes("main")
	if err != nil || len(sizes) != 1 || sizes[0].Size.Width != 300 || sizes[0].Place.Kind != "embed" {
		t.Errorf("saved sizes: %+v %v", sizes, err)
	}
}

// Resizing a block in another note produces a resize action and saves cleanly on the server.
func TestResizeInAnotherNote(t *testing.T) {
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
		sendTool(w, "size", "resize_block", `{"id":"Map.md","expectedText":"![[map.png]]","width":420,"finalReply":"Done"}`)
	})
	other := vault.Operation{Kind: vault.OpKindCreate, FileKind: vault.KindNote, OpID: "create-map", EntityID: "map-note", Path: "Map.md", Text: "Map:\n\n![[map.png]]\n", DeviceID: "map-test", DeviceSequence: 1}
	if _, err := store.Apply(other); err != nil {
		t.Fatal(err)
	}
	_, final := runEvents(t, mux, snapshot("other-size", "Main note"))
	if len(final.Actions) != 1 || final.Actions[0].Kind != ChangeKindResize || len(final.Actions[0].Sizes) != 1 || final.Actions[0].Sizes[0].Size.Width != 420 {
		t.Fatalf("actions = %+v", final.Actions)
	}
	saved, err := s.saveChanges("other-size")
	if err != nil || saved.Outcome != OutcomeApplied || saved.Error != "" {
		t.Fatalf("saved = %+v err = %v", saved, err)
	}
	sizes, err := store.EntrySizes("map-note")
	if err != nil || len(sizes) != 1 || sizes[0].Size.Width != 420 {
		t.Fatalf("sizes = %+v err = %v", sizes, err)
	}
}
