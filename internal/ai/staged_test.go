package ai

import (
	"testing"

	"folio/internal/vault"
)

func TestStagedTree(t *testing.T) {
	entry := func(id, path string, kind vault.Kind) vault.Entry { return vault.Entry{ID: id, Path: path, Kind: kind} }
	tree := []vault.Entry{
		entry("a", "A.md", vault.KindNote), entry("b", "B.md", vault.KindNote), entry("p", "Photo.png", vault.KindAsset),
		entry("trips", "Trips", vault.KindFolder), entry("porto", "Trips/Porto.md", vault.KindNote),
		{ID: "old", Path: "Old.md", Kind: vault.KindNote, Deleted: true},
	}
	note := func(path string) func(*stagedTree) bool {
		return func(s *stagedTree) bool { return s.create(path, vault.KindNote) }
	}
	folder := func(path string) func(*stagedTree) bool {
		return func(s *stagedTree) bool { return s.create(path, vault.KindFolder) }
	}
	move := func(from, to string) func(*stagedTree) bool {
		return func(s *stagedTree) bool { _, ok := s.move(from, to); return ok }
	}
	type steps = []func(*stagedTree) bool
	// Every step but the last one is possible.
	for name, tc := range map[string]struct {
		steps steps
		want  bool
	}{
		"over a note":                     {steps{note("A.md")}, false},
		"where a trashed note was":        {steps{note("Old.md")}, true},
		"not a note":                      {steps{note("C.txt")}, false},
		"invalid path":                    {steps{note("../C.md")}, false},
		"into a note":                     {steps{note("A.md/C.md")}, false},
		"twice":                           {steps{note("C.md"), note("C.md")}, false},
		"a folder that a note implied":    {steps{note("New/C.md"), folder("New")}, false},
		"a path that a move leaves":       {steps{move("A.md", "C.md"), note("A.md")}, true},
		"move over a note":                {steps{move("A.md", "B.md")}, false},
		"swap through a third path":       {steps{move("A.md", "C.md"), move("B.md", "A.md")}, true},
		"move twice":                      {steps{move("A.md", "C.md"), move("A.md", "D.md")}, false},
		"move by the new path":            {steps{move("A.md", "C.md"), move("C.md", "D.md")}, false},
		"move something new":              {steps{note("C.md"), move("C.md", "D.md")}, false},
		"move an attachment":              {steps{move("Photo.png", "Other.png")}, false},
		"move a folder into itself":       {steps{move("Trips", "Trips/Old")}, false},
		"into a moved folder":             {steps{move("Trips", "Travel"), note("Travel/Lisbon.md")}, true},
		"over the note in a moved folder": {steps{move("Trips", "Travel"), note("Travel/Porto.md")}, false},
		"a note out of a moved folder":    {steps{move("Trips", "Travel"), move("Trips/Porto.md", "Porto.md")}, true},
	} {
		s := stage(tree)
		for i, step := range tc.steps {
			want := tc.want || i < len(tc.steps)-1
			if got := step(s); got != want {
				t.Errorf("%s: step %d: got %v", name, i+1, got)
			}
		}
	}
}
