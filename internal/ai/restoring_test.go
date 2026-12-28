package ai

import (
	"fmt"
	"strings"
	"testing"

	"folio/internal/tools"
	"folio/internal/vault"
)

// changing applies operations of the owner, one after the other.
func changing(t *testing.T, store *vault.Store, ops ...vault.Operation) {
	t.Helper()
	for _, op := range ops {
		e, _ := store.Lookup(op.EntityID)
		op.OpID = "owner-" + op.EntityID + "-" + string(op.Kind) + "-" + e.Hash[:min(8, len(e.Hash))]
		op.DeviceID, op.DeviceSequence, op.BaseRevision = op.OpID, 1, e.Revision
		if _, err := store.Apply(op); err != nil {
			t.Fatal(op.EntityID, err)
		}
	}
}

// withOlder adds files with two versions each, and some that are in the trash.
func withOlder(t *testing.T, store *vault.Store) {
	t.Helper()
	for _, one := range []struct{ id, name, before, after string }{
		{"table", "table.csv", "a,b\n1,2\n", "a,b\n1,9\n3,4\n"},
		{"marked", "marked.csv", "a;b\n1;2\n", "\ufeffa;b\r\n1;9\r\n"},
		{"latin", "latin.csv", "a;e\n", "a;\xe9\n"},
		{"plan", "plan.excalidraw", "older", "newer"},
	} {
		addAsset(t, store, one.id, one.name, []byte(one.before))
		changing(t, store, vault.Operation{Kind: vault.OpKindAsset, EntityID: one.id, Path: one.name, Data: []byte(one.after)})
	}
	addAsset(t, store, "lost-csv", "lost.csv", []byte("x,y\n1,2\n"))
	addAsset(t, store, "lost-canvas", "lost.excalidraw", []byte("lost"))
	addAsset(t, store, "lost-png", "lost.png", samplePNG)
	changing(t, store, vault.Operation{Kind: vault.OpKindCreate, EntityID: "trip", Path: "Trip", FileKind: vault.KindFolder})
	addNotes(t, store, map[string]string{"Gone.md": "gone\n", "Trip/Plan.md": "Day 1\n"})
	addAsset(t, store, "km", "Trip/km.csv", []byte("km\n5\n"))
	changing(t, store, vault.Operation{Kind: vault.OpKindEdit, EntityID: "Gone-md", BaseText: new("gone\n"), Text: "gone now\n"})
	for _, id := range []string{"lost-csv", "lost-canvas", "lost-png", "Gone-md", "trip"} {
		changing(t, store, vault.Operation{Kind: vault.OpKindTrash, EntityID: id, Recursive: id == "trip"})
	}
}

// What one answer brings back or sets back can change in the same answer. Each case is
// made up to the list for the browser, and then saved without one.
func TestChangesOfWhatComesBack(t *testing.T) {
	const comments = `guide {"topic":"comments"}`
	for name, one := range map[string]struct {
		steps   []string
		actions string
		files   map[string]string // "" for one that is not there
	}{
		"a note from the trash": {
			[]string{
				`restore {"id":"Gone-md"}`,
				`patch_note {"id":"Gone.md","edits":[{"expectedText":"gone now","replacement":"back"}]}`,
				`move_entry {"id":"Gone.md","path":"Back.md"}`,
			},
			"restore Gone.md #Gone-md\nedit Gone.md #Gone-md gone now=back\nmove Gone.md > Back.md #Gone-md",
			map[string]string{"Back.md": "back\n", "Gone.md": ""},
		},
		"an older version of a note from the trash": {
			[]string{`restore {"id":"Gone-md"}`, `restore_version {"id":"Gone.md","revision":1}`},
			"restore Gone.md #Gone-md\nedit Gone.md #Gone-md  now=",
			map[string]string{"Gone.md": "gone\n"},
		},
		"a comment on a note from the trash": {
			[]string{`restore {"id":"Gone-md"}`, comments, `create_thread {"id":"Gone.md","quote":"now","text":"When?"}`},
			"restore Gone.md #Gone-md\nthread Gone.md #Gone-md open ai:When?",
			map[string]string{"Gone.md": "gone now\n"},
		},
		"a folder from the trash": {
			[]string{
				`patch_note {"id":"Other.md","edits":[{"expectedText":"not","replacement":"never"}]}`,
				`restore {"id":"trip"}`,
				`patch_note {"id":"Trip/Plan.md","edits":[{"expectedText":"1","replacement":"2"}]}`,
				`patch_note {"id":"Trip/km.csv","edits":[{"expectedText":"5","replacement":"6"}]}`,
				`move_entry {"id":"Trip","path":"Old/Trip"}`,
			},
			"edit Other.md #other not=never\nrestore Trip #trip\nedit Trip/Plan.md #Trip-Plan-md 1=2\nmove Trip > Old/Trip #trip\nedit_file Old/Trip/km.csv #km 5=6",
			map[string]string{"Old/Trip/Plan.md": "Day 2\n", "Old/Trip/km.csv": "km\n6\n", "Other.md": "never attached"},
		},
		"restored, changed and deleted again": {
			[]string{
				`restore {"id":"Gone-md"}`,
				`patch_note {"id":"Gone.md","edits":[{"expectedText":"now","replacement":"soon"}]}`,
				`trash {"id":"Gone.md"}`,
			},
			"restore Gone.md #Gone-md\nedit Gone.md #Gone-md now=soon\ntrash Gone.md #Gone-md",
			map[string]string{"Gone.md": ""},
		},
		"copies of what is in the trash": {
			[]string{
				`restore {"id":"lost-csv"}`,
				`restore {"id":"lost-png"}`,
				`restore {"id":"lost-canvas"}`,
				`duplicate_file {"sourceId":"lost.csv","path":"Copy.csv"}`,
				`patch_note {"id":"lost.csv","edits":[{"expectedText":"1,2","replacement":"3,4"}]}`,
				`duplicate_file {"sourceId":"lost.csv","path":"Next.csv"}`,
				`duplicate_file {"sourceId":"lost.png","path":"Copy.png"}`,
			},
			"restore lost.csv #lost-csv\nrestore lost.png #lost-png\nrestore lost.excalidraw #lost-canvas\n" +
				"copy Copy.csv #lost-csv @2\ncopy Next.csv #lost-csv @2\ncopy Copy.png #lost-png @2\n" +
				"edit_file Next.csv 1,2=3,4\nedit_file lost.csv #lost-csv 1,2=3,4",
			map[string]string{"lost.csv": "x,y\n3,4\n", "Copy.csv": "x,y\n1,2\n", "Next.csv": "x,y\n3,4\n", "Copy.png": string(samplePNG)},
		},
		"only an older version": {
			[]string{`restore_version {"id":"table.csv","revision":1}`, `restore_version {"id":"plan.excalidraw","revision":1}`, `restore_version {"id":"latin.csv","revision":1}`},
			"restore latin.csv #latin @1\nrestore plan.excalidraw #plan @1\nrestore table.csv #table @1",
			map[string]string{"table.csv": "a,b\n1,2\n", "plan.excalidraw": "older", "latin.csv": "a;e\n"},
		},
		"an older version with a new row": {
			[]string{
				`restore_version {"id":"table.csv","revision":1}`,
				`patch_note {"id":"table.csv","edits":[{"expectedText":"1,2\n","replacement":"1,2\n5,6\n"}]}`,
			},
			"edit_file table.csv #table 1,9\n3,4\n=1,2\n5,6\n",
			map[string]string{"table.csv": "a,b\n1,2\n5,6\n"},
		},
		"an older version in place of a change": {
			[]string{
				`patch_note {"id":"table.csv","edits":[{"expectedText":"1,9","replacement":"7,7"}]}`,
				`duplicate_file {"sourceId":"table.csv","path":"Mine.csv"}`,
				`restore_version {"id":"table.csv","revision":1}`,
				`duplicate_file {"sourceId":"table.csv","path":"Older.csv"}`,
				`move_entry {"id":"table.csv","path":"Data/table.csv"}`,
			},
			"copy Mine.csv #table\ncopy Older.csv #table\nmove table.csv > Data/table.csv #table\nrestore Data/table.csv #table @1\n" +
				"edit_file Mine.csv 1,9=7,7\nedit_file Older.csv 1,9\n3,4=1,2",
			map[string]string{"Data/table.csv": "a,b\n1,2\n", "Mine.csv": "a,b\n7,7\n3,4\n", "Older.csv": "a,b\n1,2\n"},
		},
		"a file that is deleted after all": {
			[]string{`restore_version {"id":"table.csv","revision":1}`, `restore_version {"id":"plan.excalidraw","revision":1}`, `trash {"id":"table.csv"}`, `trash {"id":"plan.excalidraw"}`},
			"trash table.csv #table\ntrash plan.excalidraw #plan",
			map[string]string{"table.csv": "", "plan.excalidraw": ""},
		},
		"the byte order mark stays": {
			[]string{
				`restore_version {"id":"marked.csv","revision":1}`,
				`patch_note {"id":"marked.csv","edits":[{"expectedText":"1;2","replacement":"1;3"}]}`,
			},
			"edit_file marked.csv #marked \r\n1;9\r\n=\n1;3\n",
			map[string]string{"marked.csv": "\ufeffa;b\n1;3\n"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			s, store, mux := fixture(t, script(t, one.steps...))
			withOlder(t, store)
			_, before := store.Tree()
			_, final := runEvents(t, mux, snapshot("back", "one two"))
			if got := summed(final.Actions); final.Error != "" || got != one.actions {
				t.Fatalf("%s\ngot\n%s\nwant\n%s", final.Error, got, one.actions)
			}
			if _, now := store.Tree(); now != before {
				t.Error("the vault changed before the end")
			}
			var saved ChangesSaved
			decode(t, call(t, mux, "POST", "/api/ai/runs/back/changes", ChangesClaim{}, 200), &saved)
			if saved.Outcome != OutcomeApplied {
				t.Errorf("%+v", saved)
			}
			for path, want := range one.files {
				e, there := s.at(path)
				if !there || want == "" {
					if there != (want != "") {
						t.Errorf("%s is there: %t", path, there)
					}
				} else if e.Kind == vault.KindNote {
					if got := read(t, store, path); got.Text != want {
						t.Errorf("%s: %q", path, got.Text)
					}
				} else if got := string(contentOf(t, store, path)); got != want {
					t.Errorf("%s: %q", path, got)
				}
			}
			if name == "a comment on a note from the trash" && len(read(t, store, "Gone.md").Threads) != 1 {
				t.Error("no comment")
			}
		})
	}
}

// The model reads what it gets back, and how each version was.
func TestWhatComesBackIsRead(t *testing.T) {
	s, store, _ := fixture(t, nil)
	withOlder(t, store)
	w := prepared(t, s, snapshot("back", "one two"))
	for _, step := range []struct{ tool, args, want string }{
		{"read", `{"id":"Gone.md"}`, "not_found"},
		{"restore", `{"id":"Gone-md"}`, `"path":"Gone.md"`},
		{"read", `{"id":"Gone.md"}`, `gone now`},
		{"patch_note", `{"id":"Gone.md","edits":[{"expectedText":"now","replacement":"soon"}]}`, `"path":"Gone.md"`},
		{"read", `{"id":"Gone.md"}`, `gone soon`},
		{"history", `{"id":"Gone.md"}`, `gone now`},
		{"restore", `{"id":"lost-csv"}`, `"path":"lost.csv"`},
		{"read_asset", `{"id":"lost.csv"}`, `x,y\n1,2`},
		{"restore_version", `{"id":"table.csv","revision":1}`, `"path":"table.csv"`},
		{"read_asset", `{"id":"table.csv"}`, `"a,b\n1,2\n"`},
		{"read_asset", `{"id":"table.csv","revision":2}`, `3,4`},
		{"restore_version", `{"id":"table.csv","revision":7}`, "invalid_revision"},
		{"restore_version", `{"id":"lost.csv","revision":1}`, `"path":"lost.csv"`},
		// The text that this one has now can't be changed. So nobody could say which
		// parts of it another text replaces.
		{"restore_version", `{"id":"latin.csv","revision":1}`, `"path":"latin.csv"`},
		{"read_asset", `{"id":"latin.csv"}`, `a;e`},
		{"patch_note", `{"id":"latin.csv","edits":[{"expectedText":"a","replacement":"b"}]}`, "not_saved"},
		{"restore_version", `{"id":"latin.csv","revision":1}`, `"path":"latin.csv"`},
		{"duplicate_file", `{"sourceId":"latin.csv","path":"Copy.csv"}`, `"path":"Copy.csv"`},
	} {
		if got := use(t, w, step.tool, step.args); !strings.Contains(got, step.want) {
			t.Errorf("%s %s: %s", step.tool, step.args, got)
		}
	}
	// An older version with the same content as the newest changes nothing.
	const want = `restore Gone.md #Gone-md
edit Gone.md #Gone-md now=soon
restore lost.csv #lost-csv
copy Copy.csv #latin @1
restore latin.csv #latin @1
restore table.csv #table @1`
	if _, actions := w.proposal(); summed(actions) != want {
		t.Error(summed(actions))
	}
}

func TestACanvasThatComesBack(t *testing.T) {
	draw := func(id, shape string) string {
		return `edit_canvas {"id":"` + id + `","add":[{"id":"` + shape + `","kind":"rect","x":0,"y":0,"width":100,"height":50}]}`
	}
	const guide = `guide {"topic":"canvas"}`
	for name, one := range map[string]struct {
		steps   []string
		calls   string // what the browser is asked for: the start, and how many edits
		actions string
		files   map[string]string
	}{
		"older and changed": {
			[]string{guide, draw("plan.excalidraw", "x"), `restore_version {"id":"plan.excalidraw","revision":1}`, `read_canvas {"id":"plan.excalidraw"}`, draw("plan.excalidraw", "a"), `duplicate_file {"sourceId":"plan.excalidraw","path":"Copy.excalidraw"}`},
			"plan@0+1 plan@1+0 plan@1+1",
			"create_canvas Copy.excalidraw #plan @1\nedit_canvas plan.excalidraw #plan @1",
			map[string]string{"plan.excalidraw": "drawn plan@1+1", "Copy.excalidraw": "drawn plan@1+1"},
		},
		"from the trash": {
			[]string{guide, `restore {"id":"lost-canvas"}`, draw("lost.excalidraw", "a")},
			"lost-canvas@2+1",
			"restore lost.excalidraw #lost-canvas\nedit_canvas lost.excalidraw #lost-canvas",
			map[string]string{"lost.excalidraw": "drawn lost-canvas@2+1"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			s, store, mux := fixture(t, script(t, one.steps...))
			withOlder(t, store)
			call(t, mux, "POST", "/api/ai/runs", snapshot("back", "one two"), 200)
			var calls []string
			browse(t, s, mux, "back", func(c tools.CanvasCall) tools.CanvasResult {
				start := fmt.Sprintf("%s@%d+%d", c.Entry.ID, c.Revision, len(c.Edits))
				calls = append(calls, start)
				return tools.CanvasResult{File: "drawn " + start}
			})
			final := followed(t, mux, "back")
			if got := strings.Join(calls, " "); got != one.calls {
				t.Errorf("asked for %s", got)
			}
			if got := summed(final.Actions); final.Error != "" || got != one.actions {
				t.Fatalf("%s\ngot\n%s\nwant\n%s", final.Error, got, one.actions)
			}
			call(t, mux, "POST", "/api/ai/runs/back/changes", ChangesClaim{}, 200)
			if got := outcomes(t, s, "back"); got != OutcomeApplied {
				t.Error(got)
			}
			for path, want := range one.files {
				if got := string(contentOf(t, store, path)); got != want {
					t.Errorf("%s: %q", path, got)
				}
			}
		})
	}
}

// What the owner drew meanwhile would be gone with an older version of the canvas. A copy
// of that version takes nothing away.
func TestAnOlderCanvasThatChangedMeanwhile(t *testing.T) {
	const back = `restore_version {"id":"plan.excalidraw","revision":1}`
	for name, one := range map[string]struct {
		steps   []string
		outcome Outcome
		text    string
	}{
		"alone":       {[]string{back}, OutcomeSkipped, "by the owner"},
		"and changed": {[]string{`guide {"topic":"canvas"}`, back, `edit_canvas {"id":"plan.excalidraw","add":[{"id":"a","kind":"rect","x":0,"y":0}]}`}, OutcomeSkipped, "by the owner"},
		// Changes of the newest version merge with those of the owner, in the browser too.
		"only changed": {[]string{`guide {"topic":"canvas"}`, `edit_canvas {"id":"plan.excalidraw","add":[{"id":"a","kind":"rect","x":0,"y":0}]}`}, OutcomeApplied, ""},
	} {
		t.Run(name, func(t *testing.T) {
			s, store, mux := fixture(t, script(t, one.steps...))
			withOlder(t, store)
			call(t, mux, "POST", "/api/ai/runs", snapshot("late", "one two"), 200)
			browse(t, s, mux, "late", func(tools.CanvasCall) tools.CanvasResult { return tools.CanvasResult{File: "drawn"} })
			changing(t, store, vault.Operation{Kind: vault.OpKindAsset, EntityID: "plan", Path: "plan.excalidraw", Data: []byte("by the owner")})
			call(t, mux, "POST", "/api/ai/runs/late/changes", ChangesClaim{}, 200)
			if got := outcomes(t, s, "late"); got != one.outcome {
				t.Error(got)
			}
			if got := string(contentOf(t, store, "plan.excalidraw")); one.text != "" && got != one.text {
				t.Errorf("%q", got)
			}
		})
	}
}

func TestACopyOfAnOlderVersionThatChangedMeanwhile(t *testing.T) {
	s, store, mux := fixture(t, script(t,
		`restore {"id":"lost-png"}`,
		`restore_version {"id":"latin.csv","revision":1}`,
		`duplicate_file {"sourceId":"latin.csv","path":"Copy.csv"}`,
	))
	withOlder(t, store)
	if _, final := runEvents(t, mux, snapshot("late", "one two")); len(final.Actions) != 3 {
		t.Fatalf("%+v", final)
	}
	e, _ := store.Lookup("latin")
	for _, c := range []change{
		{Kind: ChangeKindCopy, From: &e, Revision: 1},
		{Kind: ChangeKindCopy, From: &e},
	} {
		if err := s.check(c); err != nil {
			t.Error(err)
		}
	}
	changing(t, store, vault.Operation{Kind: vault.OpKindAsset, EntityID: "latin", Path: "latin.csv", Data: []byte("by the owner")})
	if s.check(change{Kind: ChangeKindCopy, From: &e, Revision: 1}) != nil || s.check(change{Kind: ChangeKindCopy, From: &e}) == nil {
		t.Error("only a copy of the newest version needs the same content")
	}
}
