package bridge

import (
	"maps"
	"slices"
	"testing"
)

const sectioned = "# Trip\n\nintro\n\n## Porto **2026**\n\na\n\n### Costs\n\nb\n\n## Lisbon\n\nc\n\n### Costs\n\nd\n\n" +
	"<details>\n<summary>More</summary>\n\n## Inside\n\ne\n\n</details>\n\n## Empty\n"

func TestAgentsCollapseSections(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	note := call(t, editor, "create_note", changing(0, "note", fields{"path": "Shared/trip.md", "text": sectioned}), "")
	id, revision := note["id"].(string), note["revision"]
	keys := 0
	fold := func(args fields, code string, want ...string) {
		t.Helper()
		keys++
		args["id"] = id
		out := call(t, editor, "fold_sections", changing(revision, "fold "+string(rune('a'+keys)), args), code)
		if code != "" {
			return
		}
		got := []string{}
		for _, title := range out["collapsed"].([]any) {
			got = append(got, title.(string))
		}
		if !slices.Equal(got, want) || out["revision"] != revision {
			t.Errorf("%v: %v, want %q", args, out, want)
		}
	}
	// A block is collapsed by its Markdown.
	fold(fields{"state": "collapsed", "sections": []string{"Lisbon"}}, "", "Lisbon", "More")
	fold(fields{"state": "open", "sections": []string{"More", "## Lisbon"}}, "")
	fold(fields{"state": "collapsed", "level": 2}, "", "Porto **2026**", "Lisbon", "Inside")
	fold(fields{"state": "open"}, "")
	// A title that is there twice is both, unless the call says where to start.
	fold(fields{"state": "collapsed", "sections": []string{"Costs", "Porto 2026"}}, "", "Porto **2026**", "Costs", "Costs")
	fold(fields{"state": "open", "sections": []string{"Costs"}, "from": 60}, "", "Porto **2026**", "Costs")

	fold(fields{"state": "closed"}, "invalid_arguments")
	fold(fields{"state": "open", "level": 7}, "invalid_arguments")
	fold(fields{"state": "open", "from": 3}, "invalid_arguments")
	fold(fields{"state": "open", "level": 5}, "not_found")
	fold(fields{"state": "open", "sections": []string{"Empty"}}, "not_found")
	fold(fields{"state": "open", "sections": []string{"Costs"}, "from": 500}, "not_found")
	if turned, err := w.store.Folds(id); err != nil || len(slices.Collect(maps.Keys(turned))) != 3 {
		t.Errorf("%v %v", turned, err)
	}
	if doc, err := w.store.Read(id); err != nil || doc.Text != sectioned {
		t.Errorf("%q %v", doc.Text, err)
	}

	args := changing(revision, "reader", fields{"id": id, "state": "open"})
	call(t, w.client(t, "reader"), "fold_sections", args, "insufficient_scope")
	hidden := w.entries["Shared2/hidden.md"]
	call(t, editor, "fold_sections", changing(hidden.Revision, "hidden", fields{"id": hidden.ID, "state": "open"}), "not_found")
	args["expectedRevision"] = 99
	call(t, editor, "fold_sections", args, "stale_revision")
}

func TestOutlineTellsWhatIsCollapsed(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	note := call(t, editor, "create_note", changing(0, "note", fields{"path": "Shared/trip.md", "text": sectioned}), "")
	call(t, editor, "fold_sections", changing(note["revision"], "fold", fields{"id": note["id"], "state": "collapsed", "sections": []string{"Lisbon"}}), "")
	var got []string
	for _, row := range call(t, w.client(t, "reader"), "outline", fields{"id": note["id"]}, "")["headings"].([]any) {
		h := row.(map[string]any)
		title := h["text"].(string)
		if h["block"] == true && h["level"] == nil {
			title += " (block)"
		}
		if h["collapsed"] == true {
			title += " -"
		}
		got = append(got, title)
	}
	want := []string{"Trip", "Porto **2026**", "Costs", "Lisbon -", "Costs", "More (block) -", "Inside", "Empty"}
	if !slices.Equal(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
}
