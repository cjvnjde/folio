package vault

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// edit replaces the text of a note.
func edit(t *testing.T, s *Store, id, text string) Receipt {
	t.Helper()
	e, ok := s.Lookup(id)
	if !ok {
		t.Fatalf("no note %s", id)
	}
	o := op(id, "edit", "A", int(9+e.Revision%10), e.Revision)
	o.DeviceSequence = 100 + e.Revision
	o.EditedAt = time.Now().UTC()
	o.Text = text
	return apply(t, s, o)
}

func restoreVersion(t *testing.T, s *Store, id string, revision int64) Receipt {
	t.Helper()
	e, _ := s.Lookup(id)
	o := op(id, "restore", "A", 23, e.Revision)
	o.EditedAt, o.DeviceSequence = time.Now().UTC(), 100+e.Revision
	o.RestoreRevision = revision
	return apply(t, s, o)
}

func live(t *testing.T, s *Store, dir, id string) bool {
	t.Helper()
	e, ok := s.Lookup(id)
	if !ok || e.Deleted {
		return false
	}
	if !e.DeletedAt.IsZero() {
		t.Errorf("%s still has the date of its deletion", id)
	}
	if _, err := os.Stat(filepath.Join(dir, "vault", e.Path)); err != nil {
		t.Errorf("%s is not on disk: %v", id, err)
	}
	return true
}

func TestUnusedFilesStayInTheTrashFor30Days(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	never := upload(t, s, "never", "never.png")
	removed := upload(t, s, "removed", "assets/removed.png")
	create(t, s, "page", "Page.md", "![](assets/removed.png)")
	edit(t, s, "page", "No picture.")
	start := time.Now().UTC()
	sweepAt(t, s, start.Add(day))
	for _, id := range []string{never.ID, removed.ID} {
		history, err := s.History(id, 0, 0)
		if err != nil || !history[0].Deleted || history[0].Source != SourceCleanup {
			t.Fatalf("%s is not in the trash: %+v %v", id, history, err)
		}
		if e, _ := s.Lookup(id); e.DeletedAt.Before(start) {
			t.Fatalf("%s went to the trash at %v", id, e.DeletedAt)
		}
	}
	// It is a normal member of the trash: anyone can restore it, and then it
	// stays even without a mention.
	apply(t, s, op(never.ID, "restore", "A", 12, 2))
	sweepAt(t, s, start.Add(20*day))
	if !live(t, s, dir, never.ID) {
		t.Fatal("took a restored file away again")
	}
	sweepAt(t, s, start.Add(29*day))
	if !inTrash(t, s, removed.ID) {
		t.Fatal("deleted before the 30 days were over")
	}

	// Now only the earlier version of the page mentions it.
	sweepAt(t, s, time.Now().Add(31*day))
	if !inTrash(t, s, removed.ID) {
		t.Fatal("deleted a file that an earlier version shows")
	}
	restoreVersion(t, s, "page", 1)
	if !live(t, s, dir, removed.ID) {
		t.Fatal("the file did not come back with the version that shows it")
	}

	// Without the page nobody can need it.
	edit(t, s, "page", "Again without.")
	sweepAt(t, s, time.Now().Add(32*day))
	if !inTrash(t, s, removed.ID) {
		t.Fatal("the file is not in the trash again")
	}
	apply(t, s, op("page", "trash", "A", 23, 4))
	if err := s.ClearTrashAt(s.cursor - 1); !errors.Is(err, ErrStale) {
		t.Fatal(err)
	}
	sweepAt(t, s, time.Now().Add(64*day))
	if _, err := s.History(removed.ID, 0, 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("kept the file of a page that is gone: %v", err)
	}
	if _, err := s.blobs.Lstat(removed.Hash); !os.IsNotExist(err) {
		t.Fatalf("its content is still there: %v", err)
	}
}

func TestRestoredFileKeepsItsTimeWhenItMoves(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "pic", "pic.png")
	sweepAt(t, s, time.Now().Add(day))
	apply(t, s, op("pic", "restore", "A", 12, 2))
	move := op("pic", "move", "A", 13, 3)
	move.Path = "Holiday.png"
	apply(t, s, move)
	sweepAt(t, s, time.Now().Add(29*day))
	if !live(t, s, dir, "pic") {
		t.Error("a restored file went back to the trash because it got another name")
	}
	sweepAt(t, s, time.Now().Add(31*day))
	if !inTrash(t, s, "pic") {
		t.Error("nothing uses the file, and its time is over")
	}
}

func TestUnusedFilesComeBackWithAMention(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "photo", "assets/photo.png")
	upload(t, s, "inside", "site/inside.png")
	upload(t, s, "drawing", "assets/Canvas 1.excalidraw")
	html := op("html", "asset", "A", 7, 0)
	html.Path, html.Data = "site/page.html", []byte(`<img src="inside.png">`)
	apply(t, s, html)
	upload(t, s, "one", "one/logo.png")
	upload(t, s, "deleted", "deleted.png")
	apply(t, s, op("deleted", "trash", "A", 8, 1))
	create(t, s, "page", "Page.md", "Nothing yet.")
	sweepAt(t, s, time.Now().Add(day))
	for _, id := range []string{"photo", "inside", "drawing", "html", "one"} {
		if !inTrash(t, s, id) {
			t.Fatalf("%s is not in the trash", id)
		}
	}
	upload(t, s, "two", "two/logo.png")

	edit(t, s, "page", "![](assets/photo.png) ![[two/logo.png]] ![[deleted.png]]")
	if !live(t, s, dir, "photo") {
		t.Error("an edit did not bring back the picture that it mentions")
	}
	if !inTrash(t, s, "one") {
		t.Error("brought back another file of the same name")
	}
	if !inTrash(t, s, "deleted") {
		t.Error("brought back a file that someone deleted")
	}
	edit(t, s, "page", "![](one/logo.png) ![[Canvas 1.excalidraw]]")
	if !live(t, s, dir, "one") || !live(t, s, dir, "drawing") {
		t.Error("did not bring back what the links lead to")
	}

	thread := op("page", "thread", "A", 20, 3)
	thread.Thread = &Thread{ID: "thread", Quote: "![](", To: 4, Status: "open", Messages: []Message{{ID: "m", Author: "owner", Text: "See ![[site/page.html]]"}}}
	apply(t, s, thread)
	if !live(t, s, dir, "html") || !live(t, s, dir, "inside") {
		t.Error("did not bring back a page with the picture on it")
	}
}

// The names look the same, so the link has to tell which file it means.
func TestUnusedFileStaysWhenALinkLeadsToAnotherFormOfItsName(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "one", "one/U\u0308bung.png")
	create(t, s, "page", "Page.md", "Nothing yet.")
	sweepAt(t, s, time.Now().Add(day))
	upload(t, s, "two", "two/\u00dcbung.png")
	edit(t, s, "page", "![[two/\u00dcbung.png]]")
	if !inTrash(t, s, "one") {
		t.Error("brought back another file of the same name")
	}
	edit(t, s, "page", "![[one/\u00dcbung.png]]")
	if !live(t, s, dir, "one") {
		t.Error("did not bring back what the link leads to")
	}
}

// The edit of an agent can't reach beyond the folder that it may change.
func TestUnusedFilesOutsideAGrantStay(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "outside", "outside.png")
	upload(t, s, "inside", "Work/inside.png")
	create(t, s, "page", "Work/Page.md", "Nothing yet.")
	sweepAt(t, s, time.Now().Add(day))
	o := op("page", "edit", "A", 9, 1)
	o.RestrictedFolder, o.Text = "Work", "![[outside.png]] ![[inside.png]]"
	apply(t, s, o)
	if !inTrash(t, s, "outside") || !live(t, s, dir, "inside") {
		t.Fatal("restored the wrong files")
	}
}

func TestRestoreVersionUnderRestrictedFolderSkipsOutsideUnusedAsset(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "outside", "assets/outside.png")
	create(t, s, "page", "Work/Page.md", "![](../assets/outside.png)")
	edit(t, s, "page", "Nothing.")
	sweepAt(t, s, time.Now().Add(day))
	if !inTrash(t, s, "outside") {
		t.Fatal("expected outside asset to be in trash")
	}
	o := op("page", "restore", "A", 12, 2)
	o.RestrictedFolder, o.RestoreRevision = "Work", 1
	apply(t, s, o)
	if !inTrash(t, s, "outside") {
		t.Fatal("must not revive unused asset outside RestrictedFolder")
	}
}

func TestRestoredVersionFindsFilesThatMoved(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "live", "assets/live.png")
	upload(t, s, "unused", "assets/unused.png")
	create(t, s, "page", "Page.md", "![[live.png]] ![](assets/unused.png)")
	edit(t, s, "page", "Nothing.")
	for _, id := range []string{"live", "unused"} {
		move := op(id, "move", "A", 10, 1)
		move.Path = "pictures/new " + id + ".png"
		apply(t, s, move)
	}
	create(t, s, "other", "Other.md", "![[new live.png]]")
	sweepAt(t, s, time.Now().Add(day))
	if !inTrash(t, s, "unused") || !live(t, s, dir, "live") {
		t.Fatal("the cleanup took the wrong files")
	}
	got := restoreVersion(t, s, "page", 1).Text
	if want := "![[new live.png]] ![](pictures/new%20unused.png)"; got != want {
		t.Errorf("restored %q, want %q", got, want)
	}
	if !live(t, s, dir, "unused") {
		t.Error("the file did not come back")
	}
}

func TestRestoredVersionDoesNotShowALaterFileOfTheSameName(t *testing.T) {
	s := testStore(t, t.TempDir())
	upload(t, s, "photo", "photo.png")
	create(t, s, "page", "Page.md", "![](photo.png)")
	move := op("photo", "move", "A", 10, 1)
	move.Path = "2024/photo.png"
	apply(t, s, move)
	upload(t, s, "later", "photo.png")
	if got := restoreVersion(t, s, "page", 1).Text; got != "![](2024/photo.png)" {
		t.Errorf("restored %q", got)
	}
}

func TestFileOutlivesItsFolderInTheTrash(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	folder := op("folder", "create", "A", 6, 0)
	folder.FileKind, folder.Path = KindFolder, "Trip/photos"
	apply(t, s, folder)
	upload(t, s, "photo", "Trip/photos/lake.png")
	create(t, s, "page", "Page.md", "![](Trip/photos/lake.png)")
	edit(t, s, "page", "Nothing.")
	sweepAt(t, s, time.Now().Add(day))
	apply(t, s, op("folder", "trash", "A", 12, 1))
	sweepAt(t, s, time.Now().Add(31*day))
	if _, ok := s.Lookup("folder"); ok {
		t.Fatal("the folder is still there")
	}
	restoreVersion(t, s, "page", 1)
	if e, _ := s.Lookup("photo"); !live(t, s, dir, "photo") || e.Path != "Trip/photos/lake.png" {
		t.Fatalf("the file did not come back into a folder: %+v", e)
	}
}

// The device that changed the file could not know about the cleanup.
func TestLateChangeBringsAnUnusedFileBack(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "canvas", "Canvas.excalidraw")
	sweepAt(t, s, time.Now().Add(day))
	late := op("canvas", "asset", "B", 8, 1)
	late.Data = []byte("drawn offline")
	apply(t, s, late)
	if !live(t, s, dir, "canvas") {
		t.Fatal("the change went to the trash")
	}
}

// Someone puts a large export into the folder. Folio looks through it in parts, as the
// cleanup does: a copy of it in memory could be more than the server has.
func TestLargeFileIsSearchedForUnusedFilesInParts(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "photo", "photo.png")
	upload(t, s, "one", "one/logo.png")
	upload(t, s, "two", "two/logo.png")
	sweepAt(t, s, time.Now().Add(day))
	if !inTrash(t, s, "photo") {
		t.Fatal("not the case to test")
	}
	// In lower case, so that looking for names needs no copy of the text either.
	const size = 32 << 20
	line := "a line of an export that names no file\n"
	export := strings.Repeat(line, size/len(line)) + `<img src="photo.png"><img src="one/logo.png">`
	if used := importFile(t, s, dir, "export.xml", export); used > size/4 {
		t.Errorf("read a file of %d MiB with %d MiB of memory", size>>20, used>>20)
	}
	if !live(t, s, dir, "photo") {
		t.Error("the picture at the end of the file did not come back")
	}
	// Only a link tells files of one name apart, and those of a file beyond the size
	// of a note are not read.
	if !inTrash(t, s, "one") || !inTrash(t, s, "two") {
		t.Error("brought back a file that the export may not mean")
	}
	importFile(t, s, dir, "small.xml", `<img src="one/logo.png">`)
	if !live(t, s, dir, "one") || !inTrash(t, s, "two") {
		t.Error("a small file did not bring back what its link leads to")
	}
}

// The assistant shows a picture that it made below its answer, without its name in the text.
// The same is true for what it downloaded.
func TestFilesOfAChatAreInUse(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	made, other := upload(t, s, "made", "assets/made.png"), upload(t, s, "other", "assets/other.png")
	saved := upload(t, s, "saved", "assets/film.srt")
	working, unsaved := upload(t, s, "working", "assets/Working.png"), upload(t, s, "unsaved", "assets/Not saved.png")
	if _, err := s.DB().Exec(`CREATE TABLE ai_turns(document_id TEXT, prompt TEXT, reply TEXT, activity TEXT NOT NULL DEFAULT '[]', passages TEXT NOT NULL DEFAULT '[]');
		CREATE TABLE ai_steps(step TEXT); CREATE TABLE ai_unsaved(changes TEXT);
		CREATE TABLE ai_runs(request TEXT); CREATE TABLE ai_next(request TEXT); CREATE TABLE ai_added(prompt TEXT);
		INSERT INTO ai_runs VALUES('{"prompt":"What is this?\nasked.png","passages":[{"id":1,"file":"running"}]}'),('{}');
		INSERT INTO ai_next VALUES('{"prompt":"And ![](waits.png)?","passages":[{"id":1,"file":"next"}]}');
		INSERT INTO ai_added VALUES('Look at added.png, too.');
		INSERT INTO ai_steps VALUES('{"calls":[{"content":"{\"id\":\"working\",\"path\":\"assets/Working.png\"}"}]}');
		INSERT INTO ai_unsaved VALUES('{"changes":[{"op":{"text":"![A lake](<assets/Not saved.png>)\n"}}]}');
		INSERT INTO ai_turns VALUES('','A fox','Here.','[{"kind":"read","path":"assets/other.png"},{"kind":"picture","path":"assets/made.png","picture":{"id":"made","width":4,"height":4}},{"kind":"write","path":"assets/film.srt","saved":"saved"}]','null'),('','@selection:1','Hello','[]','[{"id":1,"quote":"Hi","file":"quoted","page":2},{"id":2,"quote":"Hi"}]')`); err != nil {
		t.Fatal(err)
	}
	files := []string{"asked", "waits", "added", "running", "next", "quoted"}
	for _, id := range files {
		upload(t, s, id, id+".png")
	}
	sweepAt(t, s, time.Now().Add(day))
	for _, id := range files {
		if !live(t, s, dir, id) {
			t.Errorf("took %s.png away, which a question is about", id)
		}
	}
	if !live(t, s, dir, made.ID) || !live(t, s, dir, saved.ID) || !inTrash(t, s, other.ID) {
		t.Fatal("took the picture away, or kept a file that was only read")
	}
	if !live(t, s, dir, working.ID) || !live(t, s, dir, unsaved.ID) {
		t.Fatal("took a picture away while the assistant still works")
	}
	if _, err := s.DB().Exec(`DELETE FROM ai_turns WHERE prompt='A fox'`); err != nil {
		t.Fatal(err)
	}
	sweepAt(t, s, time.Now().Add(2*day))
	if !inTrash(t, s, made.ID) || !inTrash(t, s, saved.ID) {
		t.Fatal("kept the files of a chat that is gone")
	}
}

// putText uploads a text file, or the next version of one.
func putText(t *testing.T, s *Store, id, p, text string) {
	t.Helper()
	e, _ := s.Lookup(id)
	o := op(id, "asset", "A", int(9+e.Revision%10), e.Revision)
	o.DeviceSequence = 100 + e.Revision
	o.EditedAt = time.Now().UTC()
	o.Path, o.Data = p, []byte(text)
	apply(t, s, o)
}

func TestFiguresThatATextFileNamesStay(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	putText(t, s, "paper", "paper/main.tex", `\graphicspath{{figures/}}
\includegraphics[width=3cm]{figures/full.png} \includegraphics{short} \includegraphics{{plot.v1}}
\includegraphics{with\_mark} \input{chapter}`)
	putText(t, s, "chapter", "paper/chapter.tex", `\includegraphics{figures/nested}`)
	putText(t, s, "manual", "manual/index.rst", ".. figure:: images/manual.png\n\n.. image:: images/any.*\n")
	putText(t, s, "script", "plot.py", `show("code.png", title="titled")`)
	putText(t, s, "data", "data.json", `{"picture": "listed.png"}`)
	putText(t, s, "make", "Makefile", "all: made.png\n")
	putText(t, s, "draft", "draft.tex", `\includegraphics{orphan}`)
	create(t, s, "page", "Page.md", "[[main.tex]] [[index.rst]] [[plot.py]] [[data.json]] [[Makefile]]")
	kept := []string{"figures/full.png", "figures/short.pdf", "figures/plot.v1.png", "figures/with_mark.png", "figures/nested.png",
		"manual.png", "any.svg", "code.png", "listed.png", "made.png"}
	// Code needs the whole name, and nothing mentions the draft either.
	gone := []string{"unnamed.png", "titled.png", "orphan.png"}
	idOf := strings.NewReplacer("/", "-", ".", "-").Replace
	for _, p := range slices.Concat(kept, gone) {
		upload(t, s, idOf(p), "paper/"+p)
	}
	for days := range 2 {
		sweepAt(t, s, time.Now().Add(time.Duration(days+1)*day))
		for _, p := range kept {
			if !live(t, s, dir, idOf(p)) {
				t.Errorf("took %s away, which a text file names", p)
			}
		}
		for _, p := range append(gone, "draft") {
			if !inTrash(t, s, idOf(p)) {
				t.Errorf("kept %s, which nothing in use names", p)
			}
		}
	}
}

func TestFiguresComeBackWhenATextFileNamesThem(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	putText(t, s, "one", "one/main.tex", "Nothing yet.")
	putText(t, s, "script", "plot.py", "pass")
	create(t, s, "page", "Page.md", "[[one/main.tex]] [[plot.py]]")
	putText(t, s, "chapter", "one/parts/chapter.tex", `\includegraphics{../figures/overview} \includegraphics{results}`)
	for id, p := range map[string]string{
		"overview": "one/figures/overview.pdf", "results": "one/figures/results.pdf", "other": "two/figures/results.pdf",
		"code": "code.png", "deleted": "deleted.png",
	} {
		upload(t, s, id, p)
	}
	apply(t, s, op("deleted", "trash", "A", 8, 1))
	sweepAt(t, s, time.Now().Add(day))
	for _, id := range []string{"chapter", "overview", "results", "other", "code"} {
		if !inTrash(t, s, id) {
			t.Fatalf("%s is not in the trash", id)
		}
	}
	// The chapter comes back with the figures that it names.
	putText(t, s, "one", "one/main.tex", `\input{parts/chapter}`)
	for _, id := range []string{"chapter", "overview", "results"} {
		if !live(t, s, dir, id) {
			t.Errorf("%s did not come back", id)
		}
	}
	if !inTrash(t, s, "other") {
		t.Error("brought back the figure of another paper")
	}
	// This one is longer than a note can be.
	putText(t, s, "script", "plot.py", strings.Repeat("x = 1\n", MaxNoteBytes/6+1)+`show("code.png", "deleted.png")`)
	if !live(t, s, dir, "code") || !inTrash(t, s, "deleted") {
		t.Error("the script brought back the wrong files")
	}
}

// An earlier version of Folio moved them to the trash, because it didn't read such files.
func TestFiguresComeBackWithTheNextCleanup(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	putText(t, s, "paper", "one/main.tex", `\includegraphics{plot} \input{chapter}`)
	putText(t, s, "chapter", "one/chapter.tex", `\includegraphics{deep} \includegraphics{deleted}`)
	create(t, s, "page", "Page.md", "[[main.tex]]")
	upload(t, s, "plot", "one/plot.png")
	upload(t, s, "far", "two/plot.png")
	upload(t, s, "deep", "one/deep.png")
	upload(t, s, "other", "one/other.png")
	upload(t, s, "deleted", "one/deleted.png")
	s.mu.Lock()
	err := s.discard([]string{"chapter", "plot", "far", "deep", "other", "deleted"})
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	// The owner deletes this one too, so it stays where it is.
	apply(t, s, op("deleted", "trash", "A", 10, 2))

	sweepAt(t, s, time.Now().Add(day))
	for _, id := range []string{"plot", "chapter", "deep"} {
		if !live(t, s, dir, id) {
			t.Errorf("%s stays in the trash, although the paper uses it", id)
		}
	}
	for _, id := range []string{"far", "other", "deleted"} {
		if !inTrash(t, s, id) {
			t.Errorf("brought back %s, which the paper doesn't use or the owner deleted", id)
		}
	}
	cursor := s.cursor
	sweepAt(t, s, time.Now().Add(2*day))
	if s.cursor != cursor {
		t.Error("the next cleanup changed something again")
	}
}

// The cleanup reads the texts before it holds up anyone. What changes meanwhile counts.
func TestCleanupKnowsWhatChangedWhileItRead(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	putText(t, s, "paper", "main.tex", `\includegraphics{before}`)
	putText(t, s, "chapter", "chapter.tex", `\includegraphics{renamed}`)
	create(t, s, "page", "Page.md", "[[main.tex]] [[chapter.tex]]")
	for _, id := range []string{"before", "after", "moved", "other"} {
		upload(t, s, id, id+".png")
	}
	now := time.Now().Add(day)
	versions, err := s.versionsOf(now)
	if err != nil {
		t.Fatal(err)
	}
	texts, err := s.textsOf(t.Context(), now)
	if err != nil {
		t.Fatal(err)
	}
	putText(t, s, "paper", "main.tex", `\includegraphics{after}`)
	move := op("moved", "move", "A", 10, 1)
	move.Path = "renamed.png"
	apply(t, s, move)
	if err := s.exclusive(t.Context(), func() error { return s.cleanUp(now, versions, texts) }); err != nil {
		t.Fatal(err)
	}
	if !live(t, s, dir, "after") || !live(t, s, dir, "moved") {
		t.Error("took a figure away that a paper uses now")
	}
	if !inTrash(t, s, "before") || !inTrash(t, s, "other") {
		t.Error("kept a figure that the paper doesn't use")
	}
}

// The same text says more once it is LaTeX.
func TestFigureWaitsForAnEarlierVersionOfAPaper(t *testing.T) {
	s := testStore(t, t.TempDir())
	upload(t, s, "plot", "plot.pdf")
	upload(t, s, "other", "other.pdf")
	putText(t, s, "paper", "paper.txt", `\includegraphics{plot}`)
	create(t, s, "page", "Page.md", "[[paper.txt]]")
	move := op("paper", "move", "A", 10, 1)
	move.Path = "paper.tex"
	apply(t, s, move)
	putText(t, s, "paper", "paper.tex", "No figure.")
	sweepAt(t, s, time.Now().Add(day))
	if !inTrash(t, s, "plot") {
		t.Fatal("not the case to test")
	}
	sweepAt(t, s, time.Now().Add(32*day))
	if !inTrash(t, s, "plot") {
		t.Error("deleted a figure that an earlier version of the paper shows")
	}
	if _, ok := s.Lookup("other"); ok {
		t.Error("kept a figure that no version shows")
	}
}

// endless is a log that never ends.
type endless struct{ read int }

func (e *endless) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = '.'
	}
	e.read += len(p)
	return len(p), nil
}

func TestOnlyTheBeginningOfAHugeLogIsSearched(t *testing.T) {
	names := newFileNames()
	names.add("photo", "photo.png")
	found, log := false, &endless{}
	if err := names.search(io.MultiReader(strings.NewReader("photo.png "), log), ".log", func(string) { found = true }); err != nil {
		t.Fatal(err)
	}
	if !found || log.read > largestSearch {
		t.Errorf("found the name: %v, after %d MiB", found, log.read>>20)
	}
}
