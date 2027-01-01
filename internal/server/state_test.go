package server

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

// stateAfter gives the changes as a list such as "folder:one true". One without a value is gone.
func (a *app) stateAfter(cursor int64) (list []string, next int64) {
	a.t.Helper()
	path := "/api/state"
	if cursor != vault.NoState {
		path += fmt.Sprintf("?after=%d", cursor)
	}
	page := decode[vault.AppState](a.t, a.call("GET", path, "", 200))
	for _, one := range page.State {
		value := "gone"
		if one.Value != nil {
			value = *one.Value
		}
		list = append(list, one.Name+":"+one.Entry+" "+value)
	}
	return list, page.Cursor
}

// choose sends one change that was made some time ago. An empty value takes it away.
func (a *app) choose(name, entry, value string, ago time.Duration) {
	a.t.Helper()
	one := vault.StateChange{KeptState: vault.KeptState{Name: name, Entry: entry}, Age: ago.Milliseconds()}
	if value != "" {
		one.Value = &value
	}
	a.call("POST", "/api/state", encode(a.t, StateChanges{[]vault.StateChange{one}}), 200)
}

// another signs in on a second device of the same workspace.
func (a *app) another() *app {
	other := *a
	other.cookies = nil
	other.signIn(true)
	return &other
}

func (a *app) isState(after int64, want ...string) int64 {
	a.t.Helper()
	got, next := a.stateAfter(after)
	if !slices.Equal(got, want) {
		a.t.Errorf("after %d: got %q, want %q", after, got, want)
	}
	return next
}

func TestStateReachesOtherDevices(t *testing.T) {
	a := newApp(t)
	a.call("GET", "/api/state", "", 401)
	a.signIn(false)
	if body := a.call("GET", "/api/state", "", 200).Body.String(); body != `{"state":[],"cursor":0}` {
		t.Errorf("nothing kept: %s", body)
	}
	a.choose("theme", "", `"dark"`, 0)
	a.choose("folder", "one", "true", 0)
	seen := a.isState(0, `theme: "dark"`, "folder:one true")
	// A browser that got no answer sends the same again.
	a.choose("folder", "one", "true", 0)
	if again := a.isState(seen); again != seen {
		t.Errorf("the cursor went from %d to %d without a change", seen, again)
	}
	// One that is taken away is news only for those who can have it.
	a.choose("folder", "one", "", 0)
	a.choose("folder", "unknown", "", 0)
	a.isState(seen, "folder:one gone")
	a.isState(vault.NoState, `theme: "dark"`)
	// This device asked when there was nothing yet, and can have heard of one after that.
	a.isState(0, `theme: "dark"`, "folder:one gone")
	// The server can have an older state than a device, after a backup was restored.
	if next := a.isState(seen+100, `theme: "dark"`); next > seen+100 {
		t.Errorf("the cursor is %d", next)
	}
	a.call("GET", "/api/state?after=-1", "", 400)
}

func TestLatestChoiceCounts(t *testing.T) {
	laptop := signedIn(t)
	phone := laptop.another()
	if laptop.device == phone.device {
		t.Fatal("this is one device")
	}
	laptop.choose("scroll", "note", "1", time.Hour)
	phone.choose("scroll", "note", "2", time.Minute)
	seen := phone.isState(0, "scroll:note 2")
	// The laptop was closed before it could send this one, and hears of the later one now.
	laptop.choose("scroll", "note", "3", 10*time.Minute)
	seen = laptop.isState(seen, "scroll:note 2")
	laptop.choose("scroll", "note", "4", 0)
	seen = phone.isState(seen, "scroll:note 4")
	// It took this one less time to get here than the one before, so it only looks older.
	laptop.choose("scroll", "note", "5", time.Second)
	seen = phone.isState(seen, "scroll:note 5")
	// Going back to the default is a choice too.
	phone.choose("scroll", "note", "", time.Hour)
	seen = phone.isState(seen, "scroll:note 5")
	phone.choose("scroll", "note", "", 0)
	seen = phone.isState(seen, "scroll:note gone")
	laptop.choose("scroll", "note", "6", time.Hour)
	laptop.isState(seen, "scroll:note gone")
}

func TestStateIsChecked(t *testing.T) {
	a := signedIn(t)
	for _, wrong := range []string{
		`{"name":"","value":"1","age":0}`,
		`{"name":"` + strings.Repeat("x", 129) + `","value":"1","age":0}`,
		`{"name":"scroll","entry":"` + strings.Repeat("x", 129) + `","value":"1","age":0}`,
		`{"name":"theme","value":"","age":0}`,
		`{"name":"theme","value":"` + strings.Repeat("1", vault.LongestState+1) + `","age":0}`,
		`{"name":"theme","value":"1","age":-1}`,
	} {
		a.call("POST", "/api/state", `{"changes":[{"name":"fine","value":"1","age":0},`+wrong+`]}`, 422)
	}
	a.isState(vault.NoState)
}

func TestStateWaitsForOtherWrites(t *testing.T) {
	a := signedIn(t)
	other, err := a.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer other.Rollback()
	if _, err := other.Exec(`DELETE FROM folio_state`); err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(50*time.Millisecond, func() { other.Commit() })
	a.choose("theme", "", `"dark"`, 0)
	a.isState(vault.NoState, `theme: "dark"`)
}

func TestStateGoesWithItsNote(t *testing.T) {
	a := signedIn(t)
	note := a.createNote("Trip.md", "text")
	a.choose("scroll", note.ID, "1", 0)
	a.choose("last", "", `"`+note.ID+`"`, 0)
	a.change(vault.Operation{Kind: vault.OpKindTrash, EntityID: note.ID, BaseRevision: note.Revision, EditedAt: time.Now()}, 200)
	if got, _ := a.stateAfter(vault.NoState); len(got) != 2 {
		t.Errorf("a note in the trash can come back: %q", got)
	}
	a.call("DELETE", "/api/trash", "", 200)
	// Another device didn't know yet.
	a.another().choose("scroll", note.ID, "2", 0)
	a.isState(vault.NoState, `last: "`+note.ID+`"`)
}
