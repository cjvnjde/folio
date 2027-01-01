package vault

import (
	"strings"
	"testing"
)

// A phone was offline while the computer changed files. Its changes say up to where it knew
// them, so that a path in them means what the owner saw on the phone.

// sent returns a new note of the phone, or an edit of one that is older than all else.
func sent(t *testing.T, s *Store, kind OpKind, old Receipt, seen int64, text string) Receipt {
	t.Helper()
	note := op("new", kind, "phone", 20, 0)
	note.Path, note.Text, note.Seen = "new.md", text, seen
	if kind == OpKindEdit {
		note.EntityID, note.Path, note.BaseRevision = old.ID, old.Path, old.Revision
	}
	return apply(t, s, note)
}

func TestOfflineLinkFollowsAFileThatWasRenamed(t *testing.T) {
	for _, kind := range []OpKind{OpKindCreate, OpKindEdit} {
		t.Run(string(kind), func(t *testing.T) {
			s := testStore(t, t.TempDir())
			old := create(t, s, "old", "old.md", "")
			plan := create(t, s, "plan", "Plan.md", "")
			seen := s.cursor
			move := op("plan", "move", "computer", 5, plan.Revision)
			move.Path = "Budget.md"
			apply(t, s, move)
			if r := sent(t, s, kind, old, seen, "[[Plan]]"); r.Text != "[[Budget]]" {
				t.Fatalf("saved %q", r.Text)
			}
		})
	}
}

// The second edit builds on the first one, which the phone sent without an answer.
func TestOfflineLinkInALaterEditFollowsToo(t *testing.T) {
	s := testStore(t, t.TempDir())
	old := create(t, s, "old", "old.md", "")
	plan := create(t, s, "plan", "Plan.md", "")
	seen := s.cursor
	move := op("plan", "move", "computer", 5, plan.Revision)
	move.Path = "Budget.md"
	apply(t, s, move)
	first := op("old", "edit", "phone", 10, old.Revision)
	first.Text, first.Seen = "One\n", seen
	apply(t, s, first)
	second := op("old", "edit", "phone", 11, old.Revision)
	second.Text, second.Seen, second.ParentOpID, second.BaseText = "One\n\n[[Plan]]\n", seen, first.OpID, &first.Text
	if r := apply(t, s, second); r.Text != "One\n\n[[Budget]]\n" {
		t.Fatalf("saved %q", r.Text)
	}
}

func TestOfflineFileGoesIntoTheRenamedFolder(t *testing.T) {
	for _, mover := range []string{"computer", "phone"} {
		for _, kind := range []OpKind{OpKindCreate, OpKindAsset} {
			t.Run(mover+" "+string(kind), func(t *testing.T) {
				s := testStore(t, t.TempDir())
				create(t, s, "first", "Work/First.md", "")
				seen := s.cursor
				tree, _ := s.Tree()
				for _, e := range tree {
					if e.Kind == KindFolder {
						move := op(e.ID, "move", mover, 5, e.Revision)
						move.Path = "Projects"
						apply(t, s, move)
					}
				}
				file := op("new", kind, "phone", 20, 0)
				file.Path, file.Seen = "Work/New.md", seen
				want := "Projects/New.md"
				if kind == OpKindAsset {
					file.Path, file.Data, want = "Work/New.png", []byte("picture"), "Projects/New.png"
				}
				if mover == "phone" {
					want = file.Path // It renamed the folder itself, so it means another one.
				}
				if r := apply(t, s, file); r.Path != want {
					t.Fatalf("saved at %q, want %q", r.Path, want)
				}
			})
		}
	}
}

// Both devices add a picture with the same name, so that of the phone gets another one.
func TestPictureWithTheNameOfAnotherOne(t *testing.T) {
	for _, kind := range []OpKind{OpKindCreate, OpKindEdit} {
		for _, knows := range []bool{false, true} {
			name := string(kind) + " before the phone knows"
			if knows {
				name = string(kind) + " long after"
			}
			t.Run(name, func(t *testing.T) {
				s := testStore(t, t.TempDir())
				old := create(t, s, "old", "old.md", "")
				seen := s.cursor
				var own string
				for _, device := range []string{"computer", "phone"} {
					picture := op("of "+device, "asset", device, 9, 0)
					picture.EntityID = "of-" + device
					picture.Path, picture.Data, picture.Seen = "assets/shot.png", []byte(device), seen
					own = apply(t, s, picture).Path
				}
				if own == "assets/shot.png" {
					t.Fatal("no other name")
				}
				want := own
				if knows {
					seen, want = s.cursor, "assets/shot.png"
				}
				r := sent(t, s, kind, old, seen, "![](assets/shot.png)")
				if r.Text != "![]("+want+")" || r.Merge != "" && !strings.Contains(want, "-") {
					t.Fatalf("shows %q with the label %q, want %q", r.Text, r.Merge, want)
				}
			})
		}
	}
}

// As after a backup came back.
func TestADeviceThatHadSeenMoreThanThereIs(t *testing.T) {
	s := testStore(t, t.TempDir())
	old := create(t, s, "old", "Work/old.md", "")
	if r := sent(t, s, OpKindEdit, old, s.cursor+100, "[[old]]"); r.Text != "[[old]]" {
		t.Fatalf("saved %q", r.Text)
	}
}
