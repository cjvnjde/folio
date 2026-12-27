package vault

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio/internal/merge"
	"folio/internal/offset"
)

func TestPicturesInHTMLFollowMoves(t *testing.T) {
	s := testStore(t, t.TempDir())
	expect := func(step, id, want string) {
		t.Helper()
		if doc, err := s.Read(id); err != nil || doc.Text != want {
			t.Fatalf("%s: got %q (%v), want %q", step, doc.Text, err, want)
		}
	}
	upload := op("logo", "asset", "A", 6, 0)
	upload.Path, upload.Data = "assets/logo.png", []byte("logo")
	apply(t, s, upload)
	create(t, s, "plan", "Plan.md", "plan")
	const before = "<img src=\"assets/logo.png\">\n\n<u>[[Plan]]</u>\n"
	base := create(t, s, "trip", "Trip.md", before)
	create(t, s, "other", "Other.md", "<p><img src=\"assets/logo.png\"></p>\n")

	move := func(id, path string, hour int) {
		t.Helper()
		entry, _ := s.Lookup(id)
		o := op(id, "move", "A", hour, entry.Revision)
		o.Path = path
		apply(t, s, o)
	}
	move("trip", "Archive/Trip.md", 8)
	expect("the note moved", "trip", "<img src=\"../assets/logo.png\">\n\n<u>[[Plan]]</u>\n")
	move("logo", "Pictures/new logo.png", 9)
	move("plan", "Next.md", 10)
	const after = "<img src=\"../Pictures/new%20logo.png\">\n\n<u>[[Next]]</u>\n"
	expect("the picture moved", "trip", after)
	expect("the picture of another note moved", "other", "<p><img src=\"Pictures/new%20logo.png\"></p>\n")

	offline := op("trip", "edit", "B", 11, base.Revision)
	offline.Text = before + "\nMore\n"
	apply(t, s, offline)
	expect("an edit from before the moves", "trip", after+"\nMore\n")

	// Only what is shown as a link is a backlink.
	if in := s.Links("logo").Inbound; len(in) != 0 {
		t.Fatalf("got backlinks from HTML: %+v", in)
	}
	if in := s.Links("plan").Inbound; len(in) != 1 || in[0].ID != "trip" {
		t.Fatalf("no backlink from underlined text: %+v", in)
	}
}

// Nobody changes the links of a note in the trash when files move, so they have to
// catch up when it comes back.
func TestLinksOfARestoredNoteFollowMoves(t *testing.T) {
	s := testStore(t, t.TempDir())
	const text = "![](../photo.png) [[Plan]] [](Other.md) ![](sketch.png)"
	upload(t, s, "photo", "photo.png")
	upload(t, s, "sketch", "Trip/sketch.png")
	create(t, s, "plan", "Plan.md", "plan")
	create(t, s, "other", "Trip/Other.md", "[[Plan]]")
	create(t, s, "one", "Trip/One.md", text)
	create(t, s, "same", "Trip/Same.md", "[](One.md)")
	trip := s.items["one"].Parent

	now := func(id string, kind OpKind) {
		t.Helper()
		e, _ := s.Lookup(id)
		o := op(id, kind, "A", 1, e.Revision)
		o.EditedAt = time.Now().UTC()
		apply(t, s, o)
	}
	move := func(id, path string) {
		t.Helper()
		e, _ := s.Lookup(id)
		o := op(id, "move", "A", 12, e.Revision)
		o.Path = path
		apply(t, s, o)
	}
	expect := func(id, want string) {
		t.Helper()
		if doc, err := s.Read(id); err != nil || doc.Text != want {
			t.Errorf("%s: got %q (%v), want %q", id, doc.Text, err, want)
		}
	}
	edited := s.items["one"].EditedAt

	apply(t, s, op("one", "trash", "A", 11, 1))
	move("photo", "Pictures/lake.png")
	move("plan", "Next.md")
	// Another file has the name of the one that moved.
	upload(t, s, "later", "photo.png")
	now("one", OpKindRestore)
	const after = "![](../Pictures/lake.png) [[Next]] [](Other.md) ![](sketch.png)"
	expect("one", after)
	if !s.items["one"].EditedAt.Equal(edited) {
		t.Error("the restored note counts as edited")
	}

	// A whole folder comes back.
	now(trip, OpKindTrash)
	move("plan", "Last.md")
	now(trip, OpKindRestore)
	expect("one", "![](../Pictures/lake.png) [[Last]] [](Other.md) ![](sketch.png)")
	expect("other", "[[Last]]")
	expect("same", "[](One.md)")

	// The folder of the note moved without it.
	now("one", OpKindTrash)
	move(trip, "Travel/Trip")
	now("one", OpKindRestore)
	if e, _ := s.Lookup("one"); e.Path != "Travel/Trip/One.md" {
		t.Fatalf("not the case to test: %+v", e)
	}
	expect("one", "![](../../Pictures/lake.png) [[Last]] [](Other.md) ![](sketch.png)")
}

// Another device changes the note without knowing that it went to the trash, or that a
// file moved while it was there.
func TestLinksOfANoteThatChangesInTheTrash(t *testing.T) {
	const quote = "[[Plan]]"
	for _, tc := range []struct {
		name string
		kind OpKind
		hour int
	}{
		{"later edit", "edit", 13},
		{"earlier edit", "edit", 9},
		{"earlier comment", "thread", 9},
		{"another deletion", "trash", 13},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testStore(t, t.TempDir())
			create(t, s, "plan", "Plan.md", "plan")
			create(t, s, "one", "One.md", "one "+quote+"\n\ntwo")
			move := func(hour int, path string) {
				o := op("plan", "move", "A", hour, s.items["plan"].Revision)
				o.Path = path
				apply(t, s, o)
			}
			apply(t, s, op("one", "trash", "A", 11, 1))
			move(12, "Next.md")
			o := op("one", tc.kind, "B", tc.hour, 1)
			if tc.kind == "edit" {
				o.Text = "one " + quote + "\n\ntwo and three"
			} else if tc.kind == "thread" {
				o.Thread = &Thread{ID: "t", From: 4, To: 12, Quote: quote, Visible: quote, Status: "open", Messages: []Message{{ID: "m", Author: "owner", Text: "Why?"}}}
			}
			apply(t, s, o)
			move(14, "Last.md")
			if one := s.items["one"]; one.Deleted {
				apply(t, s, op("one", "restore", "A", 15, one.Revision))
			} else if tc.name != "later edit" {
				t.Fatal("not the case to test")
			}

			doc, err := s.Read("one")
			if err != nil || !strings.HasPrefix(doc.Text, "one [[Last]]\n") {
				t.Errorf("got %q (%v)", doc.Text, err)
			}
			if edited := doc.EditedAt.Hour(); edited != 7 && tc.kind != "edit" {
				t.Errorf("counts as edited at %d", edited)
			}
			if tc.kind == "thread" && (len(doc.Threads) != 1 || doc.Threads[0].Quote != "[[Last]]" || doc.Threads[0].Status != "open") {
				t.Errorf("the comment is %+v", doc.Threads)
			}
		})
	}
}

// Two files take turns with a name, and then a note gets a link with it. Who made that
// change, or looks at the files as they are now, means the file that has the name.
func TestNewLinkToANameThatAnotherFileHadBefore(t *testing.T) {
	for _, tc := range []struct {
		name, device string
		strict       bool
		want         string
	}{
		{"the device that renamed them", "A", false, "[[Plan]]"},
		{"an agent", "agent", true, "[[Plan]]"},
		{"a device that was offline", "B", false, "[[Old plan]]"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testStore(t, t.TempDir())
			create(t, s, "plan", "Plan.md", "old")
			create(t, s, "draft", "Draft.md", "new")
			create(t, s, "index", "Index.md", "")
			o := op("plan", "move", "A", 8, 1)
			o.Path = "Old plan.md"
			apply(t, s, o)
			o = op("draft", "move", "A", 9, 1)
			o.Path = "Plan.md"
			apply(t, s, o)
			o = op("index", "edit", tc.device, 10, 1)
			o.Text, o.Strict = "[[Plan]]", tc.strict
			if got := apply(t, s, o).Text; got != tc.want {
				t.Errorf("got %s, want %s", got, tc.want)
			}
		})
	}
}

// The same when the names only look the same: the first file has "Ü" as one letter, and
// the next one comes from a Mac, with a separate mark. The link has it as people type it.
func TestNewLinkToANameThatAnotherFileHadInAnotherForm(t *testing.T) {
	const one, two = "\u00dcbung", "U\u0308bung"
	for _, tc := range []struct {
		name, device string
		uploaded     bool // whether the first file is new too
		want         string
	}{
		{"the device that renamed them", "A", false, "![](" + one + ".png)"},
		{"the device that uploaded both", "A", true, "![](" + one + ".png)"},
		{"a device that was offline", "B", false, "![](Alt.png)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := testStore(t, t.TempDir())
			if tc.uploaded {
				create(t, s, "index", "Index.md", "")
			}
			upload(t, s, "first", one+".png")
			if !tc.uploaded {
				create(t, s, "index", "Index.md", "")
			}
			o := op("first", "move", "A", 8, 1)
			o.Path = "Alt.png"
			apply(t, s, o)
			upload(t, s, "second", two+".png")
			o = op("index", "edit", tc.device, 10, 1)
			o.Text = "![](" + one + ".png)"
			if got := apply(t, s, o).Text; got != tc.want {
				t.Errorf("got %+q, want %+q", got, tc.want)
			}
		})
	}
}

// The first file only went to another folder, so a short link with its exact name still
// leads there, and not to the new file that looks the same.
func TestNewShortLinkPrefersTheFormThatItHas(t *testing.T) {
	const one, two = "\u00dcbung", "U\u0308bung"
	s := testStore(t, t.TempDir())
	upload(t, s, "first", "assets/"+one+".png")
	create(t, s, "index", "Index.md", "")
	o := op("first", "move", "A", 8, 1)
	o.Path = "Archiv/" + one + ".png"
	apply(t, s, o)
	upload(t, s, "second", "assets/"+two+".png")
	o = op("index", "edit", "A", 10, 1)
	o.Text = "![[" + one + ".png]] ![[" + two + ".png]]"
	if got := apply(t, s, o).Text; got != o.Text {
		t.Errorf("got %+q", got)
	}
	if out := s.Links("index").Outbound; len(out) != 2 || out[0].ID != "first" || out[1].ID != "second" {
		t.Errorf("got %+v", out)
	}
}

// A new name can lead short links in other notes astray. Folio corrects them for a
// scheduled task too, but an agent has no way to change notes outside of its folder.
func TestLinksOutsideOfTheFolderOfAChange(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "day", "Daily/Monday.md", "day")
	create(t, s, "index", "Index.md", "[[Monday]]")
	createFolder(t, s, "news", "News")
	add := func(source Source, id, path string) error {
		o := op(id, "create", "B", 8, 0)
		o.Strict, o.RestrictedFolder, o.Source, o.Path = true, "News", source, path
		_, err := s.Apply(o)
		return err
	}
	if err := add(SourceMCP, "agent", "News/Monday.md"); !errors.Is(err, ErrOutside) || !errors.Is(err, ErrRejected) {
		t.Fatal(err)
	}
	if err := add(SourceTask, "outside", "Monday.md"); !errors.Is(err, ErrOutside) {
		t.Fatal(err)
	}
	if err := add(SourceTask, "task", "News/Monday.md"); err != nil {
		t.Fatal(err)
	}
	if doc, err := s.Read("index"); err != nil || doc.Text != "[[Daily/Monday]]" {
		t.Fatalf("%q %v", doc.Text, err)
	}
}

// Folio itself changes the words of these passages, so their comments stay there.
func TestCommentsFollowTheLinksInTheirPassage(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)
	upload(t, s, "photo", "assets/photo.png")
	create(t, s, "plan", "Plan.md", "plan")
	const text = "🌍\r\n\r\n![](assets/photo.png)\r\n\r\nSee [[Plan]] and [[Plan]] first. Then go.\r\n"
	base := create(t, s, "trip", "Trip.md", text)
	comment := func(id, device string, hour int, revision int64, text, quote string) {
		t.Helper()
		before, _, found := strings.Cut(text, quote)
		if !found {
			t.Fatalf("no %q in %q", quote, text)
		}
		from := offset.UTF16(before)
		o := op("trip", "thread", device, hour, revision)
		o.OpID += id
		o.Thread = &Thread{ID: id, From: from, To: from + offset.UTF16(quote), Quote: quote, Visible: quote, Status: "open", Messages: []Message{{ID: id, Author: "owner", Text: "Why?"}}}
		apply(t, s, o)
	}
	expect := func(step string, want map[string]string) {
		t.Helper()
		doc, err := s.Read("trip")
		if err != nil {
			t.Fatal(err)
		}
		if len(doc.Threads) != len(want) {
			t.Fatalf("%s: got %d threads", step, len(doc.Threads))
		}
		for _, th := range doc.Threads {
			quote, err := merge.Slice(doc.Text, th.From, th.To)
			if err != nil || th.Status != "open" || th.Quote != quote || th.Quote != want[th.ID] || th.Visible != quote {
				t.Errorf("%s: %s is %s at %q (%v): %+v", step, th.ID, th.Status, quote, err, th)
			}
		}
	}
	move := func(id, path string, hour int) {
		t.Helper()
		e, _ := s.Lookup(id)
		o := op(id, "move", "A", hour, e.Revision)
		o.Path = path
		apply(t, s, o)
	}
	comment("picture", "A", 8, 1, text, "![](assets/photo.png)")
	comment("links", "A", 9, 2, text, "See [[Plan]] and [[Plan]]")
	comment("words", "A", 10, 3, text, "Then go")

	move("photo", "assets/A lake.png", 11)
	move("plan", "Next.md", 12)
	want := map[string]string{"picture": "![](assets/A%20lake.png)", "links": "See [[Next]] and [[Next]]", "words": "Then go"}
	expect("the files got other names", want)

	move("trip", "Travel/Trip.md", 13)
	want["picture"] = "![](../assets/A%20lake.png)"
	expect("the note moved", want)

	comment("offline", "B", 14, base.Revision, text, "![](assets/photo.png)")
	want["offline"] = want["picture"]
	expect("a comment from before the moves", want)

	// Another program edits the note and renames the file.
	doc, _ := s.Read("trip")
	if err := os.WriteFile(filepath.Join(dir, "vault/Travel/Trip.md"), []byte("New\r\n"+doc.Text), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(dir, "vault/Next.md"), filepath.Join(dir, "vault/Last.md")); err != nil {
		t.Fatal(err)
	}
	if err := s.reconcile(false); err != nil {
		t.Fatal(err)
	}
	want["links"] = "See [[Last]] and [[Last]]"
	expect("changes outside Folio", want)
}
