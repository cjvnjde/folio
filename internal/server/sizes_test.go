package server

import (
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

const (
	aPicture = `"place":{"kind":"embed","from":7,"to":18,"file":"a.png","nth":0}`
	moved    = `"place":{"kind":"embed","from":90,"to":101,"file":"a.png","nth":1}`
)

// sizesAfter gives the changes as a list such as "note/one 300 @7". One without a size is gone.
func (a *app) sizesAfter(cursor int64) (list []string, next int64) {
	a.t.Helper()
	page := decode[Sizes](a.t, a.call("GET", "/api/sizes?after="+encode(a.t, cursor), "", 200))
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
