package vault

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The browser uploads a pasted image as assets/image.png. After a rename the
// name is free again, and the next image takes it.
func TestLinkToANewUploadIgnoresAnEarlierOneWithTheSameName(t *testing.T) {
	for _, kind := range []OpKind{OpKindCreate, OpKindEdit} {
		t.Run(string(kind), func(t *testing.T) {
			s := testStore(t, t.TempDir())
			note := op("n", kind, "A", 12, 0)
			note.Path, note.Text = "n.md", "![](assets/image.png)"
			if kind == OpKindEdit {
				note.BaseRevision = create(t, s, "n", "n.md", "").Revision
			}
			upload := op("first", "asset", "A", 9, 0)
			upload.Path, upload.Data = "assets/image.png", []byte("first")
			apply(t, s, upload)
			rename := op("first", "move", "A", 10, 1)
			rename.Path = "assets/diagram.png"
			apply(t, s, rename)
			upload = op("second", "asset", "A", 11, 0)
			upload.Path, upload.Data = "assets/image.png", []byte("second")
			apply(t, s, upload)

			if saved := apply(t, s, note); saved.Text != note.Text {
				t.Fatalf("the image became %q", saved.Text)
			}
		})
	}
}

func TestOfflineParentUsesSubmittedNotMergedSnapshot(t *testing.T) {
	for _, order := range []string{"ABC", "BAC", "ACB"} {
		t.Run(order, func(t *testing.T) {
			s := testStore(t, t.TempDir())
			create(t, s, "doc", "score.md", "Threshold 60%.\r\nReviewer Alex.")
			a := op("doc", "edit", "A", 9, 1)
			a.Text = "Threshold 70%.\r\nReviewer Alex."
			b := op("doc", "edit", "B", 10, 1)
			b.Text = "Threshold 75%.\r\nReviewer Alex."
			c := op("doc", "edit", "A", 11, 1)
			c.Text = "Threshold 70%.\r\nReviewer Sam."
			c.BaseText = &a.Text
			c.ParentOpID = a.OpID
			var first Receipt
			for _, letter := range order {
				r := apply(t, s, []Operation{a, b, c}[letter-'A'])
				if letter == 'A' {
					first = r
				}
			}
			doc, err := s.Read("doc")
			if err != nil || doc.Text != "Threshold 75%.\r\nReviewer Sam." {
				t.Fatalf("lost concurrent change: %q (%v)", doc.Text, err)
			}
			if duplicate := apply(t, s, a); duplicate != first {
				t.Fatalf("replay changed receipt: %+v", duplicate)
			}
			a.Text = "altered"
			if _, err := s.Apply(a); !errors.Is(err, errReuse) {
				t.Fatalf("accepted changed request: %v", err)
			}
			history, err := s.History("doc", 0, 0)
			if err != nil {
				t.Fatal(err)
			}
			for _, r := range history {
				if strings.Contains(r.Text, "70%") || r.Alternative != nil && strings.Contains(*r.Alternative, "70%") {
					return
				}
			}
			t.Fatal("lost the rejected snapshot")
		})
	}
}

func TestOfflineChainDoesNotObserveCompetingTombstone(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "n.md", "base")
	apply(t, s, op("n", "trash", "B", 12, 1))
	a := op("n", "edit", "A", 9, 1)
	a.Text = "older"
	apply(t, s, a)
	b := op("n", "edit", "A", 10, 1)
	b.ParentOpID, b.Text = a.OpID, "still older"
	if r := apply(t, s, b); !r.Deleted {
		t.Fatal("older offline draft resurrected a later deletion")
	}
	c := op("n", "edit", "A", 13, 1)
	c.ParentOpID, c.Text = b.OpID, "newer"
	if r := apply(t, s, c); r.Deleted || r.Text != "newer" {
		t.Fatalf("later draft did not restore the note: %+v", r)
	}
}

func TestIdenticalOfflineUploadsShareFile(t *testing.T) {
	s := testStore(t, t.TempDir())
	a := op("first", "asset", "A", 9, 0)
	a.Path, a.Data = "image.png", []byte("same image")
	b := op("second", "asset", "B", 10, 0)
	b.Path, b.Data = a.Path, a.Data
	apply(t, s, a)
	duplicate := apply(t, s, b)
	if entries, _ := s.Tree(); len(entries) != 1 || duplicate.ID != a.EntityID || apply(t, s, b) != duplicate {
		t.Fatalf("upload was not deduplicated: %+v", entries)
	}
	b.OpID = newID()
	if _, err := s.Apply(b); !errors.Is(err, ErrStale) {
		t.Fatalf("accepted reused provisional ID: %v", err)
	}
	move := op("second", "move", "B", 11, 0)
	move.ParentOpID, move.Path = duplicate.OpID, "renamed.png"
	if r := apply(t, s, move); r.ID != a.EntityID || r.Path != move.Path {
		t.Fatalf("queued rename lost attachment: %+v", r)
	}
}

func TestQueuedLinkTargetsUploadingDeviceBlob(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "n.md", "")
	a := op("one", "asset", "A", 9, 0)
	a.Path, a.Data = "assets/p.png", []byte("first")
	b := op("two", "asset", "B", 10, 0)
	b.Path, b.Data = a.Path, []byte("second")
	apply(t, s, a)
	uploaded := apply(t, s, b)
	if uploaded.Path == a.Path {
		t.Fatal("lost colliding upload")
	}
	doc := op("n", "edit", "B", 11, 1)
	doc.Text = "![chart](assets/p.png)"
	apply(t, s, doc)
	refs := s.Links("n").Outbound
	if len(refs) != 1 || refs[0].ID != "two" {
		t.Fatalf("attachment points at another device's file: %+v", refs)
	}
}

// Without this the device could never send the change, nor any after it.
func TestEditFromAVersionThatIsGone(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "one")
	edit := op("n", "edit", "A", 8, 1)
	edit.Text = "two"
	apply(t, s, edit)
	if err := os.Remove(filepath.Join(dir, "recovery/blobs", hash([]byte("one")))); err != nil {
		t.Fatal(err)
	}
	late := op("n", "edit", "B", 9, 1)
	late.Text = "three"
	if saved := apply(t, s, late); saved.Text != "three" || saved.Merge == "" {
		t.Fatalf("%+v", saved)
	}
}
