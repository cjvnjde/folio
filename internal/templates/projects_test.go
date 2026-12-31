package templates

import (
	"reflect"
	"testing"

	"folio/internal/vault"
)

func TestTheNameMakesANoteAProject(t *testing.T) {
	for name, want := range map[string]bool{
		"Thesis/Project.md": true, "Thesis/project.md": true, "Thesis/🎓 Project.md": true, "Project.md": true,
		"Thesis/Project plan.md": false, "Project/Notes.md": false, "Thesis/Projects.md": false,
		// These are what other notes, skills and automations start from.
		"Templates/Project.md": false, "skills/Work/Project.md": false, "automations/Project.md": false,
	} {
		if IsProject(name) != want {
			t.Errorf("%s: %v", name, !want)
		}
	}
}

func TestAllFoldersAroundAFileCount(t *testing.T) {
	var entries []vault.Entry
	for _, name := range []string{
		"Science/Thesis/🎓 Project.md", "Science/Project.md", "Science/Thesis/Sources/Project.md", "Science/Thesis 2/Project.md",
		"Zürich/Project.md", "Project.md", "Trips/Project.md", "Science/Thesis/Draft.md",
	} {
		entries = append(entries, vault.Entry{ID: name, Path: name, Kind: vault.KindNote})
	}
	entries = append(entries,
		vault.Entry{Path: "Science/Thesis/Project.md", Kind: vault.KindNote, Deleted: true},
		vault.Entry{Path: "Science/Project", Kind: vault.KindFolder},
	)
	for name, want := range map[string][]string{
		"Science/Thesis/Draft.md": {"Project.md", "Science/Project.md", "Science/Thesis/🎓 Project.md"},
		"Science/Thesis":          {"Project.md", "Science/Project.md", "Science/Thesis/🎓 Project.md"}, // a folder
		"Science/Thesis/Sources/2026/Paper.pdf": {
			"Project.md", "Science/Project.md", "Science/Thesis/🎓 Project.md", "Science/Thesis/Sources/Project.md",
		},
		"Zu\u0308rich/Hotels.md": {"Project.md", "Zürich/Project.md"},
		"Inbox.md":               {"Project.md"},
		"":                       {"Project.md"},
	} {
		var got []string
		for _, e := range Projects(entries, name) {
			got = append(got, e.Path)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%q: %q", name, got)
		}
	}
}
