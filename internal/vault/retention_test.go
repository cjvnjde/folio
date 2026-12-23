package vault

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func sweepAt(t *testing.T, s *Store, at time.Time) {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.sweep(at); err != nil {
		t.Fatal(err)
	}
}

func upload(t *testing.T, s *Store, id, p string) Receipt {
	t.Helper()
	o := op(id, "asset", "A", 7, 0)
	o.Path, o.Data = p, []byte(id)
	return apply(t, s, o)
}

func TestSweepKeepsReferencesUntilRemoved(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	files := map[string]string{
		"wiki": "art/wiki.png", "markdown": "art/My File.png", "html": "art/A&B.png",
		"first": "one/logo.png", "second": "two/logo.png", "apiID": "art/by-id.png",
		"comment": "docs/comment.pdf", "mention": "art/Shared image.png",
		"resource": "art/inside.png",
	}
	for id, p := range files {
		upload(t, s, id, p)
	}
	html := op("embed", "asset", "A", 7, 0)
	html.Path = "art/page.html"
	html.Data = []byte(strings.Repeat(" ", 32755) + `<img src="inside.png">`)
	apply(t, s, html)
	files[html.EntityID] = html.Path
	orphan := upload(t, s, "orphan", "empty/orphan.png")
	create(t, s, "page", "docs/Page.md", `See ![[art/wiki.png|100]] ![[logo.png]]
![a][img] and @art/Shared image.png. ![[art/page.html]]

[img]: ../art/My%20File.png?size=12#x

<div><img src="../art/A&amp;B.png"><a href="/api/assets/apiID">file</a></div>`)
	thread := op("page", "thread", "A", 8, 1)
	thread.Thread = &Thread{ID: "thread", Quote: "See", To: 3, Status: "open", Messages: []Message{{ID: "m", Author: "owner", Text: "[read](comment.pdf)"}}}
	apply(t, s, thread)
	now := time.Now().UTC()
	sweepAt(t, s, now)
	if _, err := s.Read(orphan.ID); err != nil {
		t.Fatal("fresh upload disappeared before the referencing edit")
	}
	sweepAt(t, s, now.Add(day))
	for id := range files {
		if _, err := s.Read(id); err != nil {
			t.Errorf("lost %s: %v", id, err)
		}
	}
	if _, err := s.History(orphan.ID, 0, 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("orphan appeared in trash or history: %v", err)
	}
	if st, err := os.Stat(filepath.Join(dir, "vault/empty")); err != nil || !st.IsDir() {
		t.Fatal("sweep removed a folder")
	}
	if _, err := os.Stat(filepath.Join(dir, "vault", orphan.Path)); !os.IsNotExist(err) {
		t.Fatalf("orphan still on disk: %v", err)
	}
	edit := op("page", "edit", "A", 9, 2)
	edit.Text = "See the comment."
	apply(t, s, edit)
	sweepAt(t, s, now.Add(2*day))
	for id := range files {
		if id == "comment" {
			if _, err := s.Read(id); err != nil {
				t.Fatal("lost file referenced in a comment")
			}
		} else if _, err := s.History(id, 0, 0); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s was retained by historical text: %v", id, err)
		}
	}
}

func TestClearTrashDefersOrphansToDailySweep(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	image := upload(t, s, "image", "art/holiday.jpg")
	icon := upload(t, s, "icon", "assets/page-icons/page.png")
	create(t, s, "page", "Holiday.md", "![[art/holiday.jpg]]")
	apply(t, s, op("page", "trash", "A", 9, 1))
	move := op(image.ID, "move", "A", 10, image.Revision)
	move.Path = "art/renamed.jpg"
	apply(t, s, move)
	at := time.Now().UTC().Add(day)
	s.mu.Lock()
	next, err := s.runDue(at)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if err := s.ClearTrash(); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	s.mu.Lock()
	_, err = s.runDue(next.Add(-time.Nanosecond))
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{image.ID, icon.ID} {
		if _, err := s.Read(id); err != nil {
			t.Fatalf("%s removed before next sweep: %v", id, err)
		}
	}
	s.mu.Lock()
	_, err = s.runDue(next)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	var m manifest
	if err := s.readPortable(manifestFile, &m); err != nil {
		t.Fatal(err)
	}
	for _, e := range m.Entries {
		if e.Kind != "folder" {
			t.Fatalf("obsolete manifest entry: %+v", e)
		}
	}
	for _, file := range []Receipt{image, icon} {
		if _, err := s.History(file.ID, 0, 0); !errors.Is(err, ErrNotFound) {
			t.Fatalf("orphan survived daily sweep: %s, %v", file.ID, err)
		}
		if _, err := s.blobs.Lstat(file.Hash); !os.IsNotExist(err) {
			t.Fatalf("orphan recovery blob still present: %s, %v", file.ID, err)
		}
	}
}

func TestTrashExpiryUsesReceiptTimeAcrossUpgrade(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	folder := op("folder", "create", "A", 6, 0)
	folder.FileKind, folder.Path = "folder", "Work"
	apply(t, s, folder)
	create(t, s, "child", "Work/Child.md", "body")
	upload(t, s, "attachment", "Work/data.csv")
	trash := apply(t, s, op("folder", "trash", "A", 8, 1))
	late := op("child", "edit", "B", 7, 1)
	late.Text = "old offline edit"
	apply(t, s, late)
	var raw string
	if err := s.db.QueryRow(`SELECT received FROM vault_operations WHERE op_id=?`, trash.OpID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	at, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		t.Fatal(err)
	}
	// Exercise initialization from a vault whose revisions predate retention.
	if _, err := s.db.Exec(`DROP TABLE vault_schedule; DROP TABLE vault_retention`); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	deadline := at.Add(30 * 24 * time.Hour)
	sweepAt(t, s, deadline.Add(-time.Nanosecond))
	if entries, _ := s.Tree(); len(entries) != 3 {
		t.Fatalf("expired early, possibly using the offline edit time: %+v", entries)
	}
	sweepAt(t, s, deadline)
	if entries, _ := s.Tree(); len(entries) != 0 {
		t.Fatalf("folder or implicit descendants survived the deadline: %+v", entries)
	}
	if _, err := s.Apply(op("child", "restore", "A", 10, 2)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("purged child restored: %v", err)
	}
}

func TestPurgeRecoveryResetsCursorAndPreservesSharedHistory(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	first := op("discard", "create", "A", 7, 0)
	first.Path, first.Text = "Same.md", "shared bytes"
	apply(t, s, first)
	edit := op("discard", "edit", "A", 8, 1)
	edit.Text = "private version"
	unique := apply(t, s, edit)
	apply(t, s, op("discard", "trash", "A", 9, 2))
	create(t, s, "survivor", first.Path, first.Text)
	edit = op("survivor", "edit", "A", 10, 1)
	edit.Text = "live replacement"
	previous := apply(t, s, edit)
	s.db.SetMaxOpenConns(1)
	if _, err := s.db.Exec(`CREATE TEMP TRIGGER crash BEFORE DELETE ON vault_revisions BEGIN SELECT RAISE(ABORT,'power loss'); END`); err != nil {
		t.Fatal(err)
	}
	if err := s.ClearTrash(); err == nil {
		t.Fatal("acknowledged an uncommitted purge")
	}
	if _, err := s.History(first.EntityID, 0, 0); err != nil {
		t.Fatalf("removed recovery data before commit: %v", err)
	}
	if err := s.Close(); err == nil {
		t.Fatal("expected unresolved purge journal")
	}
	s = testStore(t, dir)
	entries, cursor := s.Tree()
	if cursor <= previous.Cursor || len(entries) != 1 || entries[0].ID != "survivor" {
		t.Fatalf("wrong manifest after recovery: %+v @ %d", entries, cursor)
	}
	if _, err := s.Changes(previous.Cursor, 100); !errors.Is(err, ErrRefresh) {
		t.Fatalf("did not invalidate pre-purge manifest: %v", err)
	}
	if _, err := s.Apply(first); !errors.Is(err, ErrStale) {
		t.Fatalf("replay recreated a purged document: %v", err)
	}
	first.OpID = newID()
	if _, err := s.Apply(first); !errors.Is(err, ErrStale) {
		t.Fatalf("accepted a purged entity ID: %v", err)
	}
	if _, err := s.blobs.Lstat(unique.Hash); !os.IsNotExist(err) {
		t.Fatalf("unshared bytes retained: %v", err)
	}
	if history, err := s.History("survivor", 0, 0); err != nil || len(history) != 2 || history[1].Text != first.Text || history[0].Text != edit.Text {
		t.Fatalf("shared history lost: %+v %v", history, err)
	}
	fresh := create(t, s, "fresh", "New.md", "after restart")
	fresh.Text = "" // the feed only says that the note changed
	if changes, err := s.Changes(cursor, 100); err != nil || len(changes) != 1 || changes[0] != fresh {
		t.Fatalf("could not resume incremental sync: %+v %v", changes, err)
	}
}

// Such a folder can hold notes that show the picture.
func TestSweepWaitsForAFolderThatCannotBeRead(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "photo", "photo.png")
	private := filepath.Join(dir, "vault/private")
	if err := os.Mkdir(private, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := os.ReadDir(private); err == nil {
		t.Skip("this user can read everything")
	}
	now := time.Now().UTC()
	sweepAt(t, s, now.Add(2*day))
	if _, err := s.Read("photo"); err != nil {
		t.Fatalf("removed a file that may be in use: %v", err)
	}
	if err := os.Chmod(private, 0700); err != nil {
		t.Fatal(err)
	}
	sweepAt(t, s, now.Add(3*day))
	if _, err := s.Read("photo"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("kept an unused file: %v", err)
	}
}
