package vault

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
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

func content(t *testing.T, s *Store, id string) string {
	t.Helper()
	f, _, err := s.Asset(id)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	b, err := io.ReadAll(f)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// replace is the next version of an attachment, made from a revision or from an
// earlier operation of the same device.
func replace(device string, hour int, rev int64, parent string, data string) Operation {
	o := op("file", "asset", device, hour, rev)
	o.ParentOpID, o.Path, o.Data = parent, "ignored", []byte(data)
	return o
}

func TestReplacedAttachmentKeepsBothVersions(t *testing.T) {
	s := testStore(t, t.TempDir())
	attach(t, s, "file", "a.png", "one")
	desktop := replace("B", 10, 1, "", "desktop")
	apply(t, s, desktop)
	// The laptop made two versions offline, one before and one after that.
	early := replace("A", 9, 1, "", "early")
	late := replace("A", 11, 1, early.OpID, "late")
	if r := apply(t, s, early); content(t, s, "file") != "desktop" || r.Merge == "" {
		t.Fatalf("an earlier version won: %+v", r)
	}
	r := apply(t, s, late)
	if content(t, s, "file") != "late" || r.Path != "a.png" || apply(t, s, late) != r {
		t.Fatalf("lost the latest version: %+v", r)
	}
	for _, lost := range []string{"early", "desktop"} {
		if _, err := s.blobs.ReadFile(hash([]byte(lost))); err != nil {
			t.Errorf("%s: %v", lost, err)
		}
	}
}

func TestTextFilesOfTwoDevicesMerge(t *testing.T) {
	s := testStore(t, t.TempDir())
	attach(t, s, "file", "trails.csv", "Trail,Done\nPeneda,no\nPico,no\n")
	apply(t, s, replace("B", 10, 1, "", "Trail,Done\nPeneda,yes\nPico,no\n"))
	// The laptop was offline. It never saw what the desktop wrote.
	r := apply(t, s, replace("A", 9, 1, "", "Trail,Done\nPeneda,no\nPico,no\nSintra,no\n"))
	if got := content(t, s, "file"); got != "Trail,Done\nPeneda,yes\nPico,no\nSintra,no\n" || r.Merge == "" || r.Hash != hash([]byte(got)) {
		t.Fatalf("%q: %+v", got, r)
	}
	// In the same place, the later change stays.
	apply(t, s, replace("B", 12, 3, "", "Trail,Done\nPeneda,yes\nPico,maybe\nSintra,no\n"))
	apply(t, s, replace("A", 11, 3, "", "Trail,Done\nPeneda,yes\nPico,never\nSintra,soon\n"))
	if got := content(t, s, "file"); got != "Trail,Done\nPeneda,yes\nPico,maybe\nSintra,soon\n" {
		t.Fatalf("%q", got)
	}
	// What is not text can't be merged.
	apply(t, s, replace("B", 14, 5, "", "\xff\x00"))
	if r := apply(t, s, replace("A", 15, 5, "", "Trail\n")); content(t, s, "file") != "Trail\n" || r.Merge == "" {
		t.Fatalf("%+v", r)
	}
}

// A log that another program writes can be far beyond what Folio merges. Then the
// versions compete as a whole, and nothing reads them into memory to find that out.
func TestTextFileBeyondTheLimitIsNotReadToMerge(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	attach(t, s, "file", "server.log", "started\n")
	const size = 32 << 20
	line := "a line of the log\n"
	log := strings.Repeat(line, size/len(line))
	importFile(t, s, dir, "server.log", log)
	var r Receipt
	used := allocated(func() { r = apply(t, s, replace("A", 9, 1, "", "started\nstopped\n")) })
	if used > size/4 {
		t.Errorf("compared with a file of %d MiB using %d MiB of memory", size>>20, used>>20)
	}
	if r.Merge != "concurrent attachment versions retained" || r.Hash != hash([]byte(log)) {
		t.Fatalf("%+v", r.Entry)
	}
	if _, err := s.blobs.Lstat(hash([]byte("started\nstopped\n"))); err != nil {
		t.Fatalf("lost the version that came late: %v", err)
	}
}

func TestCanvasesOfTwoDevicesMerge(t *testing.T) {
	canvas := func(shapes ...string) string {
		var elements []string
		for _, s := range shapes {
			id, version, _ := strings.Cut(s, ":")
			elements = append(elements, `{"id":"`+id+`","version":`+version+`,"index":"a`+id+`"}`)
		}
		return `{"type":"excalidraw","elements":[` + strings.Join(elements, ",") + `]}`
	}
	found := func(s *Store) string {
		var d struct {
			Elements []struct {
				ID      string `json:"id"`
				Version int    `json:"version"`
			} `json:"elements"`
		}
		if err := json.Unmarshal([]byte(content(t, s, "file")), &d); err != nil {
			t.Fatal(err)
		}
		var shapes []string
		for _, e := range d.Elements {
			shapes = append(shapes, fmt.Sprintf("%s:%d", e.ID, e.Version))
		}
		return strings.Join(shapes, " ")
	}
	s := testStore(t, t.TempDir())
	attach(t, s, "file", "Plan.excalidraw", canvas("a:1", "b:1"))
	apply(t, s, replace("B", 10, 1, "", canvas("a:2", "b:1", "d:1")))
	// The laptop was offline. It never saw what the desktop drew.
	first := replace("A", 9, 1, "", canvas("a:3", "b:1", "e:1"))
	second := replace("A", 11, 1, first.OpID, canvas("a:3", "e:1"))
	if r := apply(t, s, first); found(s) != "a:2 b:1 d:1 e:1" || r.Merge == "" {
		t.Fatalf("%s: %+v", found(s), r)
	}
	// Nobody has to look at changes that didn't compete.
	if r := apply(t, s, second); found(s) != "a:2 d:1 e:1" || r.Merge != "" || r.Hash != hash([]byte(content(t, s, "file"))) {
		t.Fatalf("%s: %+v", found(s), r)
	}
	// Somebody put another file in its place.
	apply(t, s, replace("B", 12, 4, "", "not a canvas"))
	apply(t, s, replace("A", 13, 4, "", canvas("a:4")))
	if found(s) != "a:4" {
		t.Fatal(content(t, s, "file"))
	}
}
