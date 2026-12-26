package vault

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestEditOfANoteThatBecameALink(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "one")
	file := filepath.Join(dir, "vault/note.md")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("elsewhere.md", file); err != nil {
		t.Fatal(err)
	}
	edit := op("n", "edit", "A", 9, 1)
	edit.Text, edit.EditedAt = "two", time.Now().Add(time.Second)
	if saved := apply(t, s, edit); saved.Deleted || saved.Text != "two" || saved.Path == "note.md" {
		t.Fatalf("%+v", saved)
	}
	if target, err := os.Readlink(file); err != nil || target != "elsewhere.md" {
		t.Fatalf("replaced the link: %q %v", target, err)
	}
}

// A file of another user, or the lost+found folder of a new disk.
func TestUnreadableFilesDoNotStopTheVault(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	create(t, s, "known", "work/known.md", "text")
	deny := func(p string) {
		t.Helper()
		full := filepath.Join(dir, "vault", p)
		if err := os.Chmod(full, 0); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { os.Chmod(full, 0700) })
	}
	write(t, dir, "secret.md", "text")
	write(t, dir, "secret.pdf", "text")
	deny("secret.md")
	deny("secret.pdf")
	if _, err := os.ReadFile(filepath.Join(dir, "vault/secret.md")); err == nil {
		t.Skip("this user can read everything")
	}
	if err := os.Mkdir(filepath.Join(dir, "vault/lost+found"), 0); err != nil {
		t.Fatal(err)
	}
	create(t, s, "other", "other.md", "still saves")

	// Folio keeps what it knows about a file that it can't read any more.
	deny("work/known.md")
	create(t, s, "third", "third.md", "still saves")
	edit := op("known", "edit", "A", 9, 1)
	edit.Text = "more text"
	if _, err := s.Apply(edit); !errors.Is(err, ErrRejected) {
		t.Fatalf("other changes would wait for this one: %v", err)
	}
	deny("work")
	create(t, s, "fourth", "fourth.md", "still saves")
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	if got, want := livePaths(s), "work fourth.md other.md third.md work/known.md"; got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
	secret := op("secret", "create", "A", 10, 0)
	secret.Path = "secret.md"
	if _, err := s.Apply(secret); !errors.Is(err, ErrRejected) {
		t.Fatalf("took the name of a file that it can't read: %v", err)
	}
}

// Someone renames a picture in the folder. The note that shows it belongs to another
// user, or lies in a folder that Folio may not open, so its link can't follow.
func TestMoveOfAFileThatAnUnreadableNoteLinksTo(t *testing.T) {
	for _, locked := range []string{"work/note.md", "work"} {
		t.Run(locked, func(t *testing.T) {
			dir := t.TempDir()
			s, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			create(t, s, "n", "work/note.md", "![](../a.png)\n")
			upload(t, s, "a", "a.png")
			full := filepath.Join(dir, "vault", locked)
			if err := os.Chmod(full, 0); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.Chmod(full, 0700) })
			if _, err := os.ReadFile(filepath.Join(dir, "vault/work/note.md")); err == nil {
				t.Skip("this user can read everything")
			}
			if err := os.Rename(filepath.Join(dir, "vault/a.png"), filepath.Join(dir, "vault/b.png")); err != nil {
				t.Fatal(err)
			}
			create(t, s, "other", "other.md", "still saves")
			if err := s.Close(); err != nil {
				t.Fatal(err)
			}
			s = testStore(t, dir)
			if e, _ := s.Lookup("a"); e.Path != "b.png" || e.Deleted {
				t.Fatalf("lost the file that moved: %+v", e)
			}
			if d, err := s.Read("n"); err != nil || d.Text != "![](../a.png)\n" || d.Revision != 1 {
				t.Fatalf("changed a note that it can't write: %+v %v", d, err)
			}
		})
	}
}

// The new name of a picture can make the note that shows it longer than a note may be.
func TestMoveOfAFileThatMakesANoteTooLong(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	text := "![](a.png)\n"
	text += strings.Repeat("a", MaxNoteBytes-len(text))
	create(t, s, "n", "note.md", text)
	upload(t, s, "a", "a.png")
	if err := os.Rename(filepath.Join(dir, "vault/a.png"), filepath.Join(dir, "vault/a longer name.png")); err != nil {
		t.Fatal(err)
	}
	create(t, s, "other", "other.md", "still saves")
	if e, _ := s.Lookup("a"); e.Path != "a longer name.png" {
		t.Fatalf("lost the file that moved: %+v", e)
	}
	if d, err := s.Read("n"); err != nil || d.Text != text {
		t.Fatalf("changed the note: %d bytes, %v", len(d.Text), err)
	}
}

// Another program can save a note in two parts, and stop in the middle of a letter.
func TestNoteWithoutValidTextKeepsItsIdentity(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	create(t, s, "n", "note.md", "![](a.png)\n")
	upload(t, s, "a", "a.png")
	for name, content := range map[string]string{
		"half-a-letter": "Gr\xc3",
		"a-NUL":         "Gr\x00",
		"too-much-text": strings.Repeat("a", MaxNoteBytes+1),
	} {
		write(t, dir, "note.md", content)
		create(t, s, name, name+".md", "other notes still save")
		if e, _ := s.Lookup("n"); e.Deleted || e.Revision != 1 {
			t.Fatalf("%s: %+v", name, e)
		}
		edit := op("n", "edit", "A", 9, 1)
		edit.Text = "from the app"
		if _, err := s.Apply(edit); !errors.Is(err, ErrRejected) || !strings.Contains(err.Error(), "UTF-8") {
			t.Fatalf("%s: no clear answer: %v", name, err)
		}
		if data, err := os.ReadFile(filepath.Join(dir, "vault/note.md")); err != nil || string(data) != content {
			t.Fatalf("%s: changed the file: %v", name, err)
		}
	}
	// A file that it links to can still move.
	if err := os.Rename(filepath.Join(dir, "vault/a.png"), filepath.Join(dir, "vault/b.png")); err != nil {
		t.Fatal(err)
	}
	create(t, s, "last", "last.md", "still saves")
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s = testStore(t, dir)
	write(t, dir, "note.md", "Grün\n")
	create(t, s, "next", "next.md", "")
	if d, err := s.Read("n"); err != nil || d.Text != "Grün\n" {
		t.Fatalf("the note is not back: %+v %v", d, err)
	}
	if e, _ := s.Lookup("a"); e.Path != "b.png" {
		t.Fatalf("lost the file that moved: %+v", e)
	}
}

func TestRestoredVaultKeepsThreadsOfUnchangedNotes(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"same", "other"} {
		create(t, s, id, id+".md", "sample text")
		comment := op(id, "thread", "A", 8, 1)
		comment.Thread = &Thread{ID: "t", To: 6, Quote: "sample", Status: "open", Messages: []Message{{ID: "m", Author: "owner", Text: "Why?"}}}
		apply(t, s, comment)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	// A checkout of the Git repository has only the vault folder.
	fresh := t.TempDir()
	if err = os.Rename(filepath.Join(dir, "vault"), filepath.Join(fresh, "vault")); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(fresh, "vault/other.md"), []byte("sample text, edited"), 0600); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, fresh)
	for id, want := range map[string]ThreadStatus{"same": ThreadStatusOpen, "other": ThreadStatusDetached} {
		doc, err := s.Read(id)
		if err != nil || len(doc.Threads) != 1 || doc.Threads[0].Status != want {
			t.Errorf("%s: %+v %v", id, doc.Threads, err)
		}
	}
	var m Manifest
	if err = s.readPortable(ManifestFile, &m); err != nil {
		t.Fatal(err)
	}
	for _, e := range m.Entries {
		if kept := e.UpdatedAt.Year() == 2025; kept != (e.ID == "same") {
			t.Errorf("%s: updated %v", e.ID, e.UpdatedAt)
		}
		if kept := e.EditedAt.Year() == 2025; kept != (e.ID == "same") {
			t.Errorf("%s: edited %v", e.ID, e.EditedAt)
		}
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

// Programs such as rsync and unzip set the time of a file after they write it.
func TestScanFindsAChangeWithTheSameSizeAndTime(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "one")
	upload(t, s, "a", "a.png")
	time.Sleep(60 * time.Millisecond) // until another change has another time
	scan := func() {
		t.Helper()
		s.mu.Lock()
		defer s.mu.Unlock()
		if err := s.reconcile(false); err != nil {
			t.Fatal(err)
		}
	}
	scan()
	for name, content := range map[string]string{"note.md": "two", "a.png": "b"} {
		file := filepath.Join(dir, "vault", name)
		before, err := os.Stat(file)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(file, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		if err = os.Chtimes(file, before.ModTime(), before.ModTime()); err != nil {
			t.Fatal(err)
		}
		if after, err := os.Stat(file); err != nil || after.Size() != before.Size() || !after.ModTime().Equal(before.ModTime()) || !os.SameFile(before, after) {
			t.Fatalf("not the case to test: %v", err)
		}
	}
	scan()
	if d, _ := s.Read("n"); d.Text != "two" {
		t.Errorf("the note still says %q", d.Text)
	}
	if e, _ := s.Lookup("a"); e.Hash != hash([]byte("b")) {
		t.Error("the attachment is still the old one")
	}
}

// Some network file systems don't report every change. The daily cleanup reads
// all files, and an edit always reads its own.
func TestUnreportedChangesAreFound(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "one")
	create(t, s, "m", "more.md", "one")
	hide := func(name, content string) {
		t.Helper()
		write(t, dir, name, content)
		st, err := os.Stat(filepath.Join(dir, "vault", name))
		if err != nil {
			t.Fatal(err)
		}
		s.observed[name] = diskFile{kind: KindNote, token: hash([]byte("one")), stat: st, settled: true}
	}
	s.mu.Lock()
	hide("note.md", "two")
	hide("more.md", "one\ntwo")
	if err := s.reconcile(false); err != nil {
		t.Fatal(err)
	}
	if text := s.items["n"].Text; text != "one" {
		t.Fatalf("not the case to test: %q", text)
	}
	s.mu.Unlock()
	edit := op("m", "edit", "A", 9, 1)
	edit.Text, edit.EditedAt = "zero\none", time.Now()
	if got := apply(t, s, edit).Text; got != "zero\none\ntwo" {
		t.Fatalf("an edit in the app wrote %q over the change", got)
	}
	if d, _ := s.Read("n"); d.Text != "one" {
		t.Fatalf("the edit read all files again")
	}
	sweepAt(t, s, time.Now())
	if d, _ := s.Read("n"); d.Text != "two" {
		t.Fatalf("the daily cleanup did not find the change: %q", d.Text)
	}
}

// Another program can write a file again, or remove it, just after the scan read it.
// Such a file waits for the next scan, and everything else is taken over.
func TestFileThatChangesAfterTheScanReadIt(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "note.md", "one")
	upload(t, s, "a", "a.png")
	s.mu.Lock()
	defer s.mu.Unlock()
	scan := func() {
		t.Helper()
		if err := s.reconcile(false); err != nil {
			t.Fatal(err)
		}
	}
	scan()
	for name, content := range map[string]string{"note.md": "two", "a.png": "changed", "new.png": "new", "new.md": "new", "gone.png": "gone", "calm.md": "calm"} {
		write(t, dir, name, content)
	}
	files, err := s.inventory(false)
	if err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{"note.md": "three", "a.png": "changed again", "new.png": "newer", "new.md": "newer"} {
		write(t, dir, name, content)
	}
	if err := os.Remove(filepath.Join(dir, "vault/gone.png")); err != nil {
		t.Fatal(err)
	}
	if err := s.takeOver(files); err != nil {
		t.Fatalf("one file kept the others from being taken over: %v", err)
	}
	paths := func() string {
		var out []string
		for _, h := range s.items {
			if !h.Deleted {
				out = append(out, h.Path+"="+h.Text)
			}
		}
		slices.Sort(out)
		return strings.Join(out, " ")
	}
	if got := paths(); got != "a.png= calm.md=calm note.md=one" || s.items["a"].Hash != hash([]byte("a")) {
		t.Fatalf("after the scan that came too early: %s", got)
	}
	if !s.occupied("new.png") || s.allRead {
		t.Fatal("the name of a file that is not taken over yet is free")
	}
	scan()
	if got := paths(); got != "a.png= calm.md=calm new.md=newer new.png= note.md=three" || s.items["a"].Hash != hash([]byte("changed again")) {
		t.Fatalf("after the next scan: %s", got)
	}
	if s.occupied("new.png") || !s.allRead {
		t.Fatal("the scan still holds back a file")
	}
}

// A download, a copy or a log: the file grows while Folio reads it.
func TestFileThatAnotherProgramIsWriting(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s != nil {
			s.Close()
		}
	})
	create(t, s, "n", "n.md", "text")
	name := filepath.Join(dir, "vault/video.mp4.part")
	file, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	stop, done := make(chan struct{}), make(chan struct{})
	t.Cleanup(func() {
		select {
		case <-stop:
		default:
			close(stop)
		}
		<-done
	})
	go func() {
		defer close(done)
		defer file.Close()
		for {
			select {
			case <-stop:
				return
			default:
				file.Write([]byte("more of it\n"))
			}
		}
	}()
	for i := range 5 {
		create(t, s, fmt.Sprint("new", i), fmt.Sprint("new", i, ".md"), "still saves")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if s, err = Open(dir); err != nil {
		t.Fatalf("the server does not start during a download: %v", err)
	}
	close(stop)
	<-done
	create(t, s, "last", "last.md", "the next scan")
	data, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	tree, _ := s.Tree()
	for _, e := range tree {
		if e.Path == "video.mp4.part" && e.Hash == hash(data) && e.Size == int64(len(data)) {
			return
		}
	}
	t.Fatalf("the finished file of %d bytes is not there: %+v", len(data), tree)
}

// Programs make files for a moment: a lock, a copy to save from. One can be gone
// between the list of a folder and the look at the file.
func TestFilesThatComeAndGoDuringAScan(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	for i := range 200 {
		write(t, dir, fmt.Sprintf("note %03d.md", i), "text")
	}
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			name := filepath.Join(dir, "vault", fmt.Sprintf("z%d.tmp", i%20))
			os.WriteFile(name, []byte("for a moment"), 0600)
			os.Remove(name)
			folder := filepath.Join(dir, "vault", fmt.Sprintf("y%d", i%20))
			os.Mkdir(folder, 0700)
			os.Remove(folder)
		}
	}()
	defer func() {
		close(stop)
		<-done
	}()
	for i := range 300 {
		s.mu.Lock()
		err := s.reconcile(i%10 == 0)
		s.mu.Unlock()
		if err != nil {
			t.Fatalf("scan %d: %v", i, err)
		}
	}
}

// A folder that moves while the others are read is gone when the scan gets to it,
// and was already found in its new place. What is in it must stay the same entries,
// with their history and comments.
func TestFolderThatMovesDuringAScanKeepsItsEntries(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "m/note.md", "the note")
	create(t, s, "f", "b/first.md", "first")
	// The scan lists the root, then reads the folder a, which takes long, then b and
	// then m.
	if err := os.Mkdir(filepath.Join(dir, "vault/a"), 0700); err != nil {
		t.Fatal(err)
	}
	for i := range 1500 {
		write(t, dir, fmt.Sprintf("a/%04d.md", i), "text")
	}
	scan := func() time.Duration {
		t.Helper()
		start := time.Now()
		s.mu.Lock()
		err := s.reconcile(false)
		s.mu.Unlock()
		if err != nil {
			t.Fatal(err)
		}
		return time.Since(start)
	}
	note := func() (path string, entries int) {
		s.mu.RLock()
		defer s.mu.RUnlock()
		for _, h := range s.items {
			if strings.HasSuffix(h.Path, "note.md") {
				entries++
			}
		}
		if h := s.items["n"]; !h.Deleted {
			path = h.Path
		}
		return path, entries
	}
	scan()
	took := scan()
	from, to := filepath.Join(dir, "vault/m"), filepath.Join(dir, "vault/b/m")
	for i := range 40 {
		moved := make(chan error)
		go func() {
			time.Sleep(took * time.Duration(i%20) / 20)
			moved <- os.Rename(from, to)
		}()
		scan()
		if err := <-moved; err != nil {
			t.Fatal(err)
		}
		if p, entries := note(); p == "" || entries != 1 {
			t.Fatalf("move %d: the note is at %q, and has %d entries", i, p, entries)
		}
		scan()
		if p, entries := note(); p != "b/m/note.md" || entries != 1 {
			t.Fatalf("move %d: after the next scan the note is at %q, and has %d entries", i, p, entries)
		}
		if err := os.Rename(to, from); err != nil {
			t.Fatal(err)
		}
		scan()
		if p, entries := note(); p != "m/note.md" || entries != 1 {
			t.Fatalf("move %d: back in its place the note is at %q, and has %d entries", i, p, entries)
		}
	}
}

// A file that gets a new name twice while the others are read was listed under a
// name that is gone when the scan gets to it, and its last name was not listed yet.
// Its entry must not go to the trash for that.
func TestFileThatIsRenamedTwiceDuringAScanKeepsItsEntry(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	// The scan lists the folder, reads these files, which takes long, and then the note.
	for i := range 1500 {
		write(t, dir, fmt.Sprintf("%04d.md", i), "text")
	}
	create(t, s, "n", "xa.md", "the note")
	scan := func() time.Duration {
		t.Helper()
		start := time.Now()
		s.mu.Lock()
		err := s.reconcile(false)
		s.mu.Unlock()
		if err != nil {
			t.Fatal(err)
		}
		return time.Since(start)
	}
	note := func() (path string, entries int) {
		s.mu.RLock()
		defer s.mu.RUnlock()
		for _, h := range s.items {
			if strings.HasPrefix(h.Path, "x") {
				entries++
			}
		}
		if h := s.items["n"]; !h.Deleted {
			path = h.Path
		}
		return path, entries
	}
	rename := func(from, to string) error {
		return os.Rename(filepath.Join(dir, "vault", from), filepath.Join(dir, "vault", to))
	}
	scan()
	took := scan()
	for i := range 40 {
		if err := rename("xa.md", "xb.md"); err != nil {
			t.Fatal(err)
		}
		moved := make(chan error)
		go func() {
			time.Sleep(took * time.Duration(i%20) / 20)
			moved <- rename("xb.md", "xc.md")
		}()
		scan()
		if err := <-moved; err != nil {
			t.Fatal(err)
		}
		if p, entries := note(); p == "" || entries != 1 {
			t.Fatalf("rename %d: the note is at %q, and has %d entries", i, p, entries)
		}
		scan()
		if p, entries := note(); p != "xc.md" || entries != 1 {
			t.Fatalf("rename %d: after the next scan the note is at %q, and has %d entries", i, p, entries)
		}
		if err := rename("xc.md", "xa.md"); err != nil {
			t.Fatal(err)
		}
		scan()
	}
}

// A file that moves from a folder that was read to one that is read later is listed
// in both, and no error tells of it. It must not become a second entry, which would
// leave its history and comments in the trash.
func TestFileThatMovesToAFolderReadLaterKeepsItsEntry(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	create(t, s, "n", "a/note.md", "the note")
	create(t, s, "o", "c/other.md", "other")
	// The scan reads the folder a, then b, which takes long, and then c.
	if err := os.Mkdir(filepath.Join(dir, "vault/b"), 0700); err != nil {
		t.Fatal(err)
	}
	for i := range 1500 {
		write(t, dir, fmt.Sprintf("b/%04d.md", i), "text")
	}
	scan := func() time.Duration {
		t.Helper()
		start := time.Now()
		s.mu.Lock()
		err := s.reconcile(false)
		s.mu.Unlock()
		if err != nil {
			t.Fatal(err)
		}
		return time.Since(start)
	}
	note := func() (path string, entries int) {
		s.mu.RLock()
		defer s.mu.RUnlock()
		for _, h := range s.items {
			if strings.HasSuffix(h.Path, "note.md") {
				entries++
			}
		}
		if h := s.items["n"]; !h.Deleted {
			path = h.Path
		}
		return path, entries
	}
	rename := func(from, to string) error {
		return os.Rename(filepath.Join(dir, "vault", from), filepath.Join(dir, "vault", to))
	}
	scan()
	took := scan()
	for i := range 40 {
		moved := make(chan error)
		go func() {
			time.Sleep(took * time.Duration(i%20) / 20)
			moved <- rename("a/note.md", "c/note.md")
		}()
		scan()
		if err := <-moved; err != nil {
			t.Fatal(err)
		}
		if p, entries := note(); p == "" || entries != 1 {
			t.Fatalf("move %d: the note is at %q, and has %d entries", i, p, entries)
		}
		scan()
		if p, entries := note(); p != "c/note.md" || entries != 1 {
			t.Fatalf("move %d: after the next scan the note is at %q, and has %d entries", i, p, entries)
		}
		if err := rename("c/note.md", "a/note.md"); err != nil {
			t.Fatal(err)
		}
		scan()
	}
}

// Notes from a template start with the same text, so their content doesn't tell which
// one is which when their folder gets another name.
func TestAlikeNotesKeepTheirEntriesWhenTheirFolderMoves(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	want := map[string]string{"one": "new/One.md", "two": "new/Two.md", "three": "new/Three.md"}
	for id, p := range want {
		create(t, s, id, strings.Replace(p, "new", "old", 1), "")
	}
	if err := os.Rename(filepath.Join(dir, "vault/old"), filepath.Join(dir, "vault/new")); err != nil {
		t.Fatal(err)
	}
	create(t, s, "later", "later.md", "")
	for id, p := range want {
		if e, _ := s.Lookup(id); e.Path != p || e.Deleted {
			t.Errorf("%s should be at %s: %+v", id, p, e)
		}
	}
}

func TestIsSettled(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 10, 0, time.UTC)
	for age, want := range map[time.Duration]bool{
		time.Second: false, 2 * time.Second: false, 3 * time.Second: true, // a disk that only knows seconds
		10*time.Millisecond + 1: false, time.Second + 1: true,
		-time.Hour: false, // the clock of a server elsewhere
	} {
		if got := isSettled(now.Add(-age), now); got != want {
			t.Errorf("changed %v ago: %v", age, got)
		}
	}
}
