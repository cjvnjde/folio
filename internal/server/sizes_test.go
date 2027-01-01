package server

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/offset"
	"folio/internal/vault"
)

const (
	aPicture = `"place":{"kind":"embed","from":7,"to":18,"file":"a.png","nth":0}`
	moved    = `"place":{"kind":"embed","from":90,"to":101,"file":"a.png","nth":1}`
)

// sizesAfter gives the changes as a list such as "note/one 300 @7". One without a size is gone.
func (a *app) sizesAfter(cursor int64) (list []string, next int64) {
	a.t.Helper()
	page := decode[vault.Sizes](a.t, a.call("GET", "/api/sizes?after="+encode(a.t, cursor), "", 200))
	for _, one := range page.Sizes {
		text := one.Entry + "/" + one.ID
		if one.Size == nil || one.Place == nil {
			if one.Size != nil || one.Place != nil {
				a.t.Errorf("half a size: %+v", one)
			}
			list = append(list, text+" gone")
			continue
		}
		list = append(list, text+" "+encode(a.t, one.Size.Width)+" @"+encode(a.t, one.Place.From))
	}
	return list, page.Cursor
}

func (a *app) size(changes string, want int) {
	a.t.Helper()
	a.call("POST", "/api/sizes", `{"changes":[`+changes+`]}`, want)
}

func TestSizesReachOtherDevices(t *testing.T) {
	a := newApp(t)
	a.call("GET", "/api/sizes?after=0", "", 401)
	a.signIn(false)
	is := func(after int64, want ...string) int64 {
		t.Helper()
		got, next := a.sizesAfter(after)
		if !slices.Equal(got, want) {
			t.Errorf("after %d: got %q, want %q", after, got, want)
		}
		return next
	}
	if body := a.call("GET", "/api/sizes?after=0", "", 200).Body.String(); body != `{"sizes":[],"cursor":0}` {
		t.Errorf("no sizes: %s", body)
	}
	// A browser that got no answer sends the same again.
	for range 2 {
		a.size(`{"entry":"note","id":"one",`+aPicture+`,"size":{"width":300,"height":0}},
			{"entry":"note","id":"two",`+aPicture+`,"size":{"width":0,"height":80,"columns":[64,90]}}`, 200)
	}
	seen := is(0, "note/one 300 @7", "note/two 0 @7")
	if again := is(seen); again != seen {
		t.Errorf("the cursor went from %d to %d without a change", seen, again)
	}

	// The text around a block changed on a device that doesn't know its latest size.
	a.size(`{"entry":"note","id":"one",`+aPicture+`,"size":{"width":200,"height":0}}`, 200)
	a.size(`{"entry":"note","id":"one",`+moved+`}`, 200)
	is(seen, "note/one 200 @90")

	// One that is taken away is news only for those who can have it.
	a.size(`{"entry":"note","id":"one"},{"entry":"note","id":"unknown"}`, 200)
	next := is(seen, "note/one gone")
	is(0, "note/two 0 @7")
	a.size(`{"entry":"note","id":"one",`+moved+`}`, 200)
	is(next)

	// The server has an older state than the device.
	if got, cursor := a.sizesAfter(next + 50); len(got) != 1 || cursor != next {
		t.Errorf("ahead of the server: %q up to %d", got, cursor)
	}
	a.call("GET", "/api/sizes?after=-1", "", 400)
	a.call("GET", "/api/sizes", "", 400)
}

func TestSizesAreChecked(t *testing.T) {
	a := signedIn(t)
	const size = `"size":{"width":300,"height":0}`
	for _, wrong := range []string{
		`{"entry":"","id":"one",` + aPicture + `,` + size + `}`,
		`{"entry":"note","id":"",` + aPicture + `,` + size + `}`,
		`{"entry":"note","id":"` + strings.Repeat("x", 129) + `"}`,
		`{"entry":"note","id":"one",` + size + `}`,
		`{"entry":"note","id":"one","place":{"kind":"","from":0,"to":1},` + size + `}`,
		`{"entry":"note","id":"one","place":{"kind":"embed","from":3,"to":3},` + size + `}`,
		`{"entry":"note","id":"one","place":{"kind":"embed","from":0,"to":1,"nth":-1},` + size + `}`,
		`{"entry":"note","id":"one",` + aPicture + `,"size":{"width":-1,"height":0}}`,
		`{"entry":"note","id":"one",` + aPicture + `,"size":{"width":300,"height":16385}}`,
		`{"entry":"note","id":"one",` + aPicture + `,"size":{"width":300,"height":0,"columns":[0]}}`,
	} {
		a.size(`{"entry":"note","id":"fine",`+aPicture+`,`+size+`},`+wrong, 422)
	}
	if got, _ := a.sizesAfter(0); got != nil {
		t.Errorf("a refused request left %q", got)
	}
}

func TestSizesWaitForOtherWrites(t *testing.T) {
	a := signedIn(t)
	other, err := a.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer other.Rollback()
	if _, err := other.Exec(`DELETE FROM folio_sizes`); err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(50*time.Millisecond, func() { other.Commit() })
	a.size(`{"entry":"note","id":"one",`+aPicture+`,"size":{"width":300,"height":0}}`, 200)
	if got, _ := a.sizesAfter(0); !slices.Equal(got, []string{"note/one 300 @7"}) {
		t.Errorf("after the other write: %q", got)
	}
}

func TestSizesGoWithTheirNote(t *testing.T) {
	a := signedIn(t)
	note := a.createNote("Trip.md", "![[a.png]]")
	size := `{"entry":"` + note.ID + `","id":"one",` + aPicture + `,"size":{"width":300,"height":0}}`
	a.size(size, 200)
	a.size(`{"entry":"other","id":"one",`+aPicture+`,"size":{"width":300,"height":0}}`, 200)
	a.change(vault.Operation{Kind: vault.OpKindTrash, EntityID: note.ID, BaseRevision: note.Revision, EditedAt: time.Now()}, 200)
	if got, _ := a.sizesAfter(0); len(got) != 2 {
		t.Errorf("in the trash: %q", got)
	}
	a.call("DELETE", "/api/trash", "", 200)
	// A device that comes back can still have it.
	a.size(size, 200)
	if got, _ := a.sizesAfter(0); !slices.Equal(got, []string{"other/one 300 @7"}) {
		t.Errorf("after the note is gone for good: %q", got)
	}
}

// place of the size with an ID as all devices get it, such as "embed 7-18 a.png 0".
func (a *app) place(id string) string {
	a.t.Helper()
	page := decode[vault.Sizes](a.t, a.call("GET", "/api/sizes?after=0", "", 200))
	i := slices.IndexFunc(page.Sizes, func(one vault.KeptSize) bool { return one.ID == id })
	if i < 0 {
		a.t.Fatalf("no size %s", id)
	}
	p := page.Sizes[i].Place
	mark := "-"
	if p.File != nil {
		mark = *p.File
	} else if p.Start != nil {
		mark = *p.Start
	}
	if p.Nth != nil {
		mark += fmt.Sprint(" ", *p.Nth)
	}
	return fmt.Sprintf("%s %d-%d %s", p.Kind, p.From, p.To, mark)
}

// keep gives a block of a note a size, as the browser does it: file is what it shows, or
// empty for a block that goes by its start. The first one of a text has the number 0.
func (a *app) keep(note vault.Receipt, id, kind, block, file string, nth int) {
	a.t.Helper()
	text := strings.ReplaceAll(a.text(note.ID), "\r\n", "\n")
	from := -1
	for range nth + 1 {
		from += 1 + strings.Index(text[from+1:], block)
	}
	place := vault.BlockPlace{Kind: kind, From: offset.UTF16(text[:from]), Nth: &nth}
	place.To = place.From + offset.UTF16(block)
	if place.File = &file; file == "" {
		place.File, place.Start = nil, &block
	}
	a.size(encode(a.t, vault.KeptSize{Entry: note.ID, ID: id, Place: &place, Size: &vault.BlockSize{Width: 300}}), 200)
}

func (a *app) text(id string) string {
	a.t.Helper()
	doc, err := a.store.Read(id)
	if err != nil {
		a.t.Fatal(err)
	}
	return doc.Text
}

func (a *app) move(id, path string) {
	a.t.Helper()
	now, _ := a.store.Lookup(id)
	a.change(vault.Operation{Kind: vault.OpKindMove, EntityID: id, BaseRevision: now.Revision, Path: path}, 200)
}

func (a *app) expectPlaces(step string, want map[string]string) {
	a.t.Helper()
	for id, place := range want {
		if got := a.place(id); got != place {
			a.t.Errorf("%s: %s is at %q, want %q", step, id, got, place)
		}
	}
}

func TestSizesFollowRenamedFiles(t *testing.T) {
	a := signedIn(t)
	photo, same, plan := a.upload("Shot.png", "one", 200).EntityID, a.upload("Trip/Shot.png", "two", 200).EntityID, a.createNote("Plan.md", "").ID
	note := a.createNote("Trip.md", "🙂 [[Plan]]\r\n\r\n![[Shot.png]] ![[Shot.png]]\r\n\r\n![](Trip/Shot.png)\r\n\r\n| [[Plan]] |\r\n| - |\r\n\r\n<img src=\"Shot.png\">\r\n")
	const table = "| [[Plan]] |\n| - |"
	a.keep(note, "second", "embed", "![[Shot.png]]", "Shot.png", 1)
	a.keep(note, "row", "gallery", "![[Shot.png]] ![[Shot.png]]", "Shot.png", 0)
	a.keep(note, "other", "embed", "![](Trip/Shot.png)", "Shot.png", 0)
	a.size(`{"entry":"`+note.ID+`","id":"other","place":{"kind":"embed","from":42,"to":60,"file":"Shot.png","nth":2}}`, 200)
	a.keep(note, "table", "table", table, "", 0)
	a.keep(note, "image", "html", `<img src="Shot.png">`, "", 0)
	a.size(`{"entry":"`+note.ID+`","id":"older","place":{"kind":"embed","from":27,"to":40},"size":{"width":80,"height":0}}`, 200)
	a.size(`{"entry":"`+note.ID+`","id":"waits","place":{"kind":"embed","from":0,"to":9,"file":"Unknown.png","nth":0},"size":{"width":80,"height":0}}`, 200)
	before := map[string]string{
		"second": "embed 27-40 Shot.png 1", "row": "gallery 13-40 Shot.png 0", "other": "embed 42-60 Shot.png 2",
		"table": "table 62-80 " + table + " 0", "image": `html 82-102 <img src="Shot.png"> 0`,
		"older": "embed 27-40 -", "waits": "embed 0-9 Unknown.png 0",
	}
	a.expectPlaces("before", before)
	_, cursor := a.sizesAfter(0)
	news, leave := a.store.WatchSizes()
	defer leave()

	a.move(photo, "my setup.png")
	if text := a.text(note.ID); !strings.Contains(text, `![[my setup.png]] ![[my setup.png]]`) || !strings.Contains(text, `<img src="my%20setup.png">`) {
		t.Fatalf("the links: %q", text)
	}
	a.expectPlaces("a picture has another name", map[string]string{
		"second": "embed 31-48 my setup.png 1", "row": "gallery 13-48 my setup.png 0", "other": "embed 50-68 Shot.png 0",
		"table": "table 70-88 " + table + " 0", "image": `html 90-116 <img src="my%20setup.png"> 0`,
		"older": "embed 31-48 -", "waits": "embed 0-9 Unknown.png 0",
	})
	select {
	case <-news:
	default:
		t.Error("the devices don't hear of it")
	}
	if got, _ := a.sizesAfter(cursor); len(got) != 6 || !strings.Contains(strings.Join(got, " "), "/second 300 @31") {
		t.Errorf("the devices get %q", got)
	}

	// Another folder is no news for a picture, except for one that goes by its HTML tag.
	_, cursor = a.sizesAfter(0)
	a.move(photo, "Trip/my setup.png")
	if got, _ := a.sizesAfter(cursor); !slices.Equal(got, []string{note.ID + "/image 300 @90"}) {
		t.Errorf("after a move to another folder: %q", got)
	}
	a.move(photo, "Shot.png")
	a.move(plan, "Next week.md")
	a.expectPlaces("a page has another name", map[string]string{
		"table": "table 67-90 | [[Next week]] |\n| - | 0", "second": "embed 32-45 Shot.png 1", "other": "embed 47-65 Shot.png 2",
	})
	a.move(plan, "Plan.md")
	a.expectPlaces("all names are as before", before)
	a.move(same, "Trip/setup.png")
	a.expectPlaces("the other picture of this name", map[string]string{"second": before["second"], "other": "embed 42-61 setup.png 0"})
}

func TestSizesFollowFilesOnTheDisk(t *testing.T) {
	a := signedIn(t)
	photo := a.upload("Shot.png", "a picture", 200).EntityID
	note, both := a.createNote("Trip.md", "![[Shot.png]]"), a.createNote("Both.md", "![[Shot.png]] ![[Shot.png]]")
	a.keep(note, "one", "embed", "![[Shot.png]]", "Shot.png", 0)
	a.keep(both, "two", "embed", "![[Shot.png]]", "Shot.png", 1)
	// From when the link still had a label.
	a.size(`{"entry":"`+note.ID+`","id":"label","place":{"kind":"embed","from":0,"to":19,"file":"Shot.png","nth":0},"size":{"width":80,"height":0}}`, 200)
	vaultDir := filepath.Join(a.dir, "vault")
	rename := func(from, to string) {
		t.Helper()
		if err := os.Rename(filepath.Join(vaultDir, from), filepath.Join(vaultDir, to)); err != nil {
			t.Fatal(err)
		}
	}
	look := func() error { return nil }

	// Another program changes the links of one note itself.
	if err := a.store.Locked(func() error {
		rename("Shot.png", "setup.png")
		return os.WriteFile(filepath.Join(vaultDir, "Both.md"), []byte("New\n\n![[setup.png]] ![[setup.png]]"), 0600)
	}); err != nil {
		t.Fatal(err)
	}
	if err := a.store.Locked(look); err != nil {
		t.Fatal(err)
	}
	if now, _ := a.store.Lookup(photo); now.Path != "setup.png" || a.text(note.ID) != "![[setup.png]]" {
		t.Fatalf("%s in %q", now.Path, a.text(note.ID))
	}
	a.expectPlaces("a file has another name", map[string]string{"one": "embed 0-14 setup.png 0", "label": "embed 0-14 setup.png 0", "two": "embed 20-34 setup.png 1"})

	// Nobody corrects the links of a note in the trash until it comes back.
	a.change(vault.Operation{Kind: vault.OpKindTrash, EntityID: note.ID, BaseRevision: 2}, 200)
	a.move(photo, "desk.png")
	a.expectPlaces("the note is in the trash", map[string]string{"one": "embed 0-14 setup.png 0", "two": "embed 19-32 desk.png 1"})
	now, _ := a.store.Lookup(note.ID)
	a.change(vault.Operation{Kind: vault.OpKindRestore, EntityID: note.ID, BaseRevision: now.Revision}, 200)
	a.expectPlaces("the note is back", map[string]string{"one": "embed 0-13 desk.png 0"})
}

// A device without a connection chose sizes for a picture that has another name by now.
func TestSizesFindRenamedFiles(t *testing.T) {
	a := signedIn(t)
	photo := a.upload("Shot.png", "a picture", 200).EntityID
	a.upload("other.png", "another", 200)
	note := a.createNote("Trip.md", "![[other.png]]\n\n![[Shot.png]]\n\n![[Shot.png]]")
	a.move(photo, "draft.png")
	a.move(photo, "setup.png")
	late := `{"entry":"` + note.ID + `","id":"late","place":{"kind":"embed","from":31,"to":44,"file":"Shot.png","nth":1}`
	a.size(late+`,"size":{"width":300,"height":0}}`, 200)
	a.expectPlaces("a late size", map[string]string{"late": "embed 32-46 setup.png 1"})

	// The device has to hear of it each time, or it would keep the name that it sent.
	_, cursor := a.sizesAfter(0)
	a.size(late+`}`, 200)
	a.expectPlaces("a late place", map[string]string{"late": "embed 32-46 setup.png 1"})
	if got, _ := a.sizesAfter(cursor); !slices.Equal(got, []string{note.ID + "/late 300 @32"}) {
		t.Errorf("the device gets %q", got)
	}
	a.size(`{"entry":"`+note.ID+`","id":"unknown","place":{"kind":"embed","from":0,"to":9,"file":"Unknown.png","nth":0},"size":{"width":80,"height":0}}`, 200)
	a.expectPlaces("a picture that is not there", map[string]string{"unknown": "embed 0-9 Unknown.png 0"})
}
