package vault

import (
	"context"
	"encoding/json/v2"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testStore(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	return s
}
func op(id string, kind OpKind, device string, hour int, rev int64) Operation {
	return Operation{OpID: newID(), EntityID: id, DeviceID: device, DeviceSequence: int64(hour), Kind: kind, BaseRevision: rev, EditedAt: time.Date(2025, 3, 1, hour, 0, 0, 0, time.UTC)}
}
func apply(t *testing.T, s *Store, o Operation) Receipt {
	t.Helper()
	r, err := s.Apply(o)
	if err != nil {
		t.Fatalf("%s %s: %v", o.Kind, o.EntityID, err)
	}
	return r
}
func create(t *testing.T, s *Store, id, p, text string) Receipt {
	t.Helper()
	o := op(id, "create", "A", 7, 0)
	o.Path = p
	o.Text = text
	return apply(t, s, o)
}
func TestSearchRanksExactBeforeTyposWithSourceOffsets(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "typo", "a.md", "𐐀\r\ninstalation")
	create(t, s, "exact", "sub/z.md", "Installation")
	create(t, s, "other", "ignore.md", "unrelated")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if hits := s.SearchContext(ctx, "installation", ""); len(hits) != 0 {
		t.Fatal("canceled search returned results")
	}
	for _, query := range []string{"installation", "instxllation"} {
		hits := s.SearchContext(t.Context(), query, "")
		if len(hits) != 2 || hits[0].ID != "exact" || hits[1].ID != "typo" || hits[1].From != 4 {
			t.Fatalf("%q: %+v", query, hits)
		}
	}
	if hits := s.SearchContext(t.Context(), "installaton", "sub"); len(hits) != 1 || hits[0].ID != "exact" {
		t.Fatalf("scope lost: %+v", hits)
	}
	if hits := s.SearchContext(t.Context(), "xyz", ""); len(hits) != 0 {
		t.Fatalf("short query matched unrelated text: %+v", hits)
	}
}

func TestTagsFollowEditsAndIncludeNestedOnes(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "a", "a.md", "Pack #Trip")
	create(t, s, "b", "b.md", "🌱 #trip/hiking and #trip")
	create(t, s, "c", "c.md", "---\ntags: [trip, food]\n---\nSoup")
	all := s.Tags()
	if len(all) != 3 || all[0].Name != "food" || all[1].Name != "trip" || all[2].Name != "trip/hiking" ||
		strings.Join(all[1].Notes, "") != "abc" {
		t.Fatalf("%+v", all)
	}
	hits := s.Tagged("TRIP")
	if len(hits) != 3 || hits[0].From != 5 || hits[1].From != 3 || hits[2].Excerpt != "Soup" {
		t.Fatalf("%+v", hits)
	}
	if hits := s.Tagged("trip/hiking"); len(hits) != 1 || hits[0].ID != "b" {
		t.Fatalf("%+v", hits)
	}
	edit := op("b", "edit", "A", 8, 1)
	edit.Text = "Nothing left"
	apply(t, s, edit)
	apply(t, s, op("c", "trash", "A", 9, 1))
	if all := s.Tags(); len(all) != 1 || all[0].Name != "Trip" || len(all[0].Notes) != 1 {
		t.Fatalf("%+v", all)
	}
}
func TestCommentEditSurvivesStaleReplyAndDeleteIsFinal(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "doc", "Note.md", "sample")
	thread := Thread{ID: "thread", Quote: "sample", To: 6, Status: "open", Messages: []Message{{ID: "one", Author: "user", Text: "original"}}}
	post := op("doc", "thread", "A", 8, 1)
	post.Thread = &thread
	apply(t, s, post)

	change := op("doc", "thread", "A", 9, 2)
	edited := thread
	edited.Messages = []Message{{ID: "one", Author: "user", Text: "corrected"}}
	change.Thread, change.EditMessageID = &edited, "one"
	apply(t, s, change)
	reply := op("doc", "thread", "B", 10, 2)
	thread.Messages = append(thread.Messages, Message{ID: "two", Author: "ai", Text: "response"})
	reply.Thread = &thread
	apply(t, s, reply)
	doc, err := s.Read("doc")
	if err != nil || len(doc.Threads) != 1 || len(doc.Threads[0].Messages) != 2 || doc.Threads[0].Messages[0].Text != "corrected" {
		t.Fatalf("lost message edit or concurrent reply: %+v %v", doc, err)
	}

	remove := op("doc", "thread", "A", 11, doc.Revision)
	remove.DeleteThread, remove.Thread = true, &thread
	apply(t, s, remove)
	late := op("doc", "thread", "B", 12, doc.Revision)
	late.Thread = &thread
	apply(t, s, late)
	doc, err = s.Read("doc")
	if err != nil || len(doc.Threads) != 0 || doc.Text != "sample" {
		t.Fatalf("delete left a comment or touched the Markdown: %+v %v", doc, err)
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
			history, err := s.History("doc")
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

func TestCrashAfterFolderWriteBeforeFinalize(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	create(t, s, "target", "old/target.md", "body")
	create(t, s, "ref", "index.md", "[[old/target|go]]")
	entries, _ := s.Tree()
	var folder Entry
	for _, e := range entries {
		if e.Path == "old" {
			folder = e
		}
	}
	o := op(folder.ID, "move", "A", 12, folder.Revision)
	o.Path = "new"
	// A failing finalize leaves the synced file batch and durable redo record
	// but no visible partial revision. The temporary trigger dies on close.
	s.DB().SetMaxOpenConns(1)
	if _, err = s.DB().Exec(`CREATE TEMP TRIGGER crash BEFORE INSERT ON vault_revisions BEGIN SELECT RAISE(ABORT,'power loss'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Apply(o); err == nil {
		t.Fatal("acknowledged uncommitted changes")
	}
	if d, err := s.Read("ref"); err != nil || d.Text != "[[old/target|go]]" {
		t.Fatalf("leaked batch: %+v %v", d, err)
	}
	if err = s.Close(); err == nil {
		t.Fatal("unfinished journal was not reported")
	}
	reopened := testStore(t, dir)
	if d, err := reopened.Read("ref"); err != nil || d.Text != "[[new/target|go]]" {
		t.Fatalf("missing rewrite: %+v %v", d, err)
	}
	before, c := reopened.Tree()
	r := apply(t, reopened, o)
	if r.Cursor != c || r.Path != "new" {
		t.Fatalf("non-idempotent replay: %+v (%v)", r, before)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "vault/new/target.md")); err != nil || string(b) != "body" {
		t.Fatalf("lost file: %q %v", b, err)
	}
}

func TestIndependentMovesAndDiskEdit(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "hello\nworld")
	x := op("n", "move", "x", 10, 1)
	x.Path = "nested/note.md"
	apply(t, s, x)
	y := op("n", "move", "y", 9, 1)
	y.Path = "renamed.md"
	r := apply(t, s, y)
	if r.Path != "nested/renamed.md" {
		t.Fatal(r.Path)
	}
	if err := os.WriteFile(filepath.Join(dir, "vault", r.Path), []byte("goodbye\nworld"), 0600); err != nil {
		t.Fatal(err)
	}
	z := op("n", "edit", "z", 11, r.Revision)
	z.Text = "hello\nEarth"
	z.Strict = true
	if _, err := s.Apply(z); !errors.Is(err, ErrStale) {
		t.Fatalf("agent failed to detect terminal save: %v", err)
	}
	z.Strict = false
	if r := apply(t, s, z); r.Text != "goodbye\nEarth" {
		t.Fatal(r.Text)
	}
}

func TestConcurrentFolderCycleUsesSameRootInEitherOrder(t *testing.T) {
	for _, first := range []string{"a", "b"} {
		t.Run(first, func(t *testing.T) {
			s := testStore(t, t.TempDir())
			for _, name := range []string{"a", "b"} {
				o := op(name, "create", "x", 7, 0)
				o.FileKind, o.Path = "folder", name
				apply(t, s, o)
			}
			a, b := op("a", "move", "x", 10, 1), op("b", "move", "y", 11, 1)
			a.Path, b.Path = "b/a", "a/b"
			if first == "a" {
				apply(t, s, a)
				apply(t, s, b)
			} else {
				apply(t, s, b)
				apply(t, s, a)
			}
			tree, _ := s.Tree()
			if len(tree) != 2 || tree[0].ID != "a" || tree[0].Path != "a" || tree[1].Path != "a/b" {
				t.Fatalf("broken cycle: %+v", tree)
			}
		})
	}
}

func TestHistoryPageExclusiveAcrossMove(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "first.md", "original")
	move := op("n", "move", "A", 8, 1)
	move.Path = "next.md"
	apply(t, s, move)
	edit := op("n", "edit", "A", 9, 2)
	edit.Text = "current"
	apply(t, s, edit)
	recent, err := s.HistoryPage("n", 0, 2)
	if err != nil || len(recent) != 2 || recent[0].Text != "current" || recent[1].Path != "next.md" {
		t.Fatalf("%+v %v", recent, err)
	}
	earlier, err := s.HistoryPage("n", recent[1].Revision, 2)
	if err != nil || len(earlier) != 1 || earlier[0].Path != "first.md" || earlier[0].Text != "original" {
		t.Fatalf("%+v %v", earlier, err)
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

func TestLaterChildEditSurvivesParentDeletion(t *testing.T) {
	for _, first := range []string{"trash", "edit"} {
		t.Run(first, func(t *testing.T) {
			s := testStore(t, t.TempDir())
			create(t, s, "n", "work/n.md", "draft")
			create(t, s, "other", "work/other.md", "unrelated")
			tree, _ := s.Tree()
			var trash Operation
			for _, e := range tree {
				if e.Path == "work" {
					trash = op(e.ID, "trash", "X", 10, e.Revision)
				}
			}
			edit := op("n", "edit", "Y", 11, 1)
			edit.Text = "kept"
			if first == "trash" {
				apply(t, s, trash)
				apply(t, s, edit)
			} else {
				apply(t, s, edit)
				apply(t, s, trash)
			}
			if d, err := s.Read("n"); err != nil || d.Path != "work/n.md" || d.Text != "kept" {
				t.Fatalf("missing child: %+v %v", d, err)
			}
			if _, err := s.Read("other"); !errors.Is(err, ErrNotFound) {
				t.Fatal("unrelated sibling was restored")
			}
		})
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

func TestPortableRestoreAndSymlinkBoundary(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	empty := op("folder", "create", "x", 8, 0)
	empty.Path, empty.FileKind = "empty", "folder"
	apply(t, s, empty)
	create(t, s, "n", "portable.md", "untouched\r\n")
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	// Mimic a Git-only checkout: move the working tree but neither SQLite,
	// recovery objects, nor empty directories.
	fresh := t.TempDir()
	if err = os.Rename(filepath.Join(dir, "vault"), filepath.Join(fresh, "vault")); err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(filepath.Join(fresh, "vault/empty")); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(".workspace", filepath.Join(fresh, "vault/alias")); err != nil {
		t.Fatal(err)
	}
	r := testStore(t, fresh)
	if d, err := r.Read("n"); err != nil || d.Text != "untouched\r\n" {
		t.Fatalf("portable restore changed note: %+v %v", d, err)
	}
	if d, err := r.Read("folder"); err != nil || d.Path != "empty" {
		t.Fatalf("empty directory lost: %+v %v", d, err)
	}
	bad := op("bad", "create", "y", 9, 0)
	bad.Path = "alias/injected.md"
	if _, err := r.Apply(bad); err == nil {
		t.Fatal("allowed a metadata alias")
	}
	if _, err = os.Stat(filepath.Join(fresh, "vault/.workspace/injected.md")); !os.IsNotExist(err) {
		t.Fatal("unexpected write to metadata")
	}
}

func TestResolveDetachedThread(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "note.md", "quote")
	c := op("n", "thread", "A", 8, 1)
	c.Thread = &Thread{ID: "t", From: 0, To: 5, Quote: "quote", Status: "open", Messages: []Message{{ID: "m1", Author: "owner", Text: "first"}}}
	apply(t, s, c)
	check := func(status ThreadStatus) {
		t.Helper()
		doc, err := s.Read("n")
		if err != nil || len(doc.Threads) != 1 || doc.Threads[0].Status != status {
			t.Fatalf("want %s: %+v, %v", status, doc.Threads, err)
		}
	}
	edit := op("n", "edit", "A", 9, 2)
	edit.Text = "absent"
	apply(t, s, edit)
	check("detached")
	resolve := op("n", "thread", "A", 10, 3)
	resolve.Thread = &Thread{ID: "t", Status: "resolved"}
	apply(t, s, resolve)
	check("resolved")
	edit = op("n", "edit", "A", 11, 4)
	edit.Text = "short"
	apply(t, s, edit)
	check("resolved")
	reopen := op("n", "thread", "A", 12, 5)
	reopen.Thread = &Thread{ID: "t", Status: "open"}
	apply(t, s, reopen)
	check("detached")
}

func TestThreadRebaseAndConcurrentReply(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "note.md", "\U0001F30D\r\nquote")
	c := op("n", "thread", "A", 8, 1)
	c.Thread = &Thread{ID: "t", From: 4, To: 9, Quote: "quote", Status: "open", Messages: []Message{{ID: "m1", Author: "owner", Text: "first"}}}
	apply(t, s, c)
	resolve := op("n", "thread", "B", 9, 2)
	resolve.Thread = &Thread{ID: "t", Status: "resolved"}
	apply(t, s, resolve)
	e := op("n", "edit", "C", 10, 3)
	e.Text = "intro\n\U0001F30D\r\nquote"
	apply(t, s, e)
	reply := op("n", "thread", "A", 11, 2)
	reply.Thread = &Thread{ID: "t", Status: "open", Messages: []Message{{ID: "m2", Author: "owner", Text: "later"}}}
	apply(t, s, reply)
	doc, err := s.Read("n")
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Threads) != 1 || doc.Threads[0].Status != "open" || doc.Threads[0].From != 10 || len(doc.Threads[0].Messages) != 2 {
		t.Fatalf("bad merged thread: %+v", doc.Threads)
	}
}

func TestHistoryBranchKeepsBothPaths(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "n", "branch.md", "original")
	edit := op("n", "edit", "A", 8, 1)
	edit.Text = "first path"
	apply(t, s, edit)
	restore := op("n", "restore", "A", 9, 2)
	restore.RestoreRevision = 1
	apply(t, s, restore)
	next := op("n", "edit", "A", 10, 3)
	next.Text = "second path"
	apply(t, s, next)
	rows, err := s.History("n")
	if err != nil || len(rows) != 4 || rows[0].Text != "second path" || rows[0].BranchFrom != 0 || rows[1].BranchFrom != 1 || rows[1].Text != "original" || rows[2].Text != "first path" {
		t.Fatalf("unexpected history %+v %v", rows, err)
	}
}

func TestRepeatedFolderTrashKeepsNewOccupantAndOriginalRestoreGroup(t *testing.T) {
	s := testStore(t, t.TempDir())
	folder := op("old", "create", "A", 7, 0)
	folder.FileKind, folder.Path = "folder", "Projects"
	apply(t, s, folder)
	create(t, s, "original", "Projects/Work/Note.md", "original")
	create(t, s, "separate", "Projects/Separate.md", "separate")
	// Even devices which reuse a timestamp and sequence have distinct operations.
	apply(t, s, op("separate", "trash", "A", 9, 1))
	apply(t, s, op("old", "trash", "A", 9, 1))

	replacement := op("replacement", "create", "B", 10, 0)
	replacement.Path, replacement.Text = "Projects/Work/Note.md", "new work"
	apply(t, s, replacement)
	// Another device also trashed the original folder before syncing.
	repeated := apply(t, s, op("old", "trash", "C", 11, 1))
	original, _ := s.Lookup("original")
	separate, _ := s.Lookup("separate")
	if repeated.TrashGroup == "" || original.TrashGroup != repeated.TrashGroup || separate.TrashGroup == repeated.TrashGroup {
		t.Fatalf("incorrect trash groups: %+v %+v %+v", repeated.Entry, original, separate)
	}
	if got, err := s.Read("replacement"); err != nil || got.Path != replacement.Path || got.Text != replacement.Text {
		t.Fatalf("repeat trash affected a different folder: %+v %v", got, err)
	}
	restored := apply(t, s, op("old", "restore", "A", 12, repeated.Revision))
	if got, err := s.Read("original"); err != nil || got.TrashGroup != "" || restored.TrashGroup != "" || got.Path != restored.Path+"/Work/Note.md" || got.Text != "original" {
		t.Fatalf("lost original restore group: %+v %v", got, err)
	}
	if _, err := s.Read("separate"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("restored independently deleted note: %v", err)
	}
	if got, err := s.Read("replacement"); err != nil || got.Path != replacement.Path {
		t.Fatalf("restore displaced new folder: %+v %v", got, err)
	}
}

func TestHistoryDistinguishesClearedAlternativeFromAbsentAlternative(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "doc", "A.md", "original")
	later := op("doc", "edit", "B", 11, 1)
	later.Text = "updated"
	apply(t, s, later)
	apply(t, s, op("doc", "edit", "A", 10, 1)) // a stale edit cleared the whole note
	rows, err := s.History("doc")
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 || rows[0].Text != later.Text {
		t.Fatalf("expected a retained edit, got %+v", rows)
	}
	raw, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	var wire []struct {
		Alternative *string `json:"alternative"`
	}
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatal(err)
	}
	if wire[0].Alternative == nil || *wire[0].Alternative != "" || wire[1].Alternative != nil {
		t.Fatalf("incorrect history alternatives: %s", raw)
	}
}

func TestIntroducingARootNotePreservesShortLinkIdentity(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "origin", "P/Weekly.md", "original")
	create(t, s, "doc", "P/Index.md", "[[Weekly]] and ![[Weekly#Plan]]")
	create(t, s, "other", "Scratch.md", "new")
	mv := op("other", "move", "A", 10, 1)
	mv.Path = "Weekly.md"
	apply(t, s, mv)
	if links := s.Links("origin"); len(links.Inbound) != 2 {
		t.Fatalf("lost destinations %+v", links)
	}
}
