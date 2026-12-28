package server

import (
	"encoding/json/v2"
	"fmt"
	"slices"
	"strings"
	"testing"

	"folio/internal/vault"
)

// foldsAfter gives the changes as a list such as "note/one turned".
func (a *app) foldsAfter(cursor int64) (list []string, next int64) {
	a.t.Helper()
	path := "/api/folds"
	if cursor != vault.NoFolds {
		path += fmt.Sprintf("?after=%d", cursor)
	}
	page := decode[vault.Folds](a.t, a.call("GET", path, "", 200))
	for _, one := range page.Folds {
		state := " as it is"
		if one.Turned {
			state = " turned"
		}
		list = append(list, one.Entry+"/"+one.Section+state)
	}
	return list, page.Cursor
}

func (a *app) fold(want int, changes ...vault.KeptFold) {
	a.t.Helper()
	body, err := json.Marshal(FoldsChange{changes})
	if err != nil {
		a.t.Fatal(err)
	}
	a.call("POST", "/api/folds", string(body), want)
}

func TestFoldsReachOtherDevices(t *testing.T) {
	a := newApp(t)
	a.call("GET", "/api/folds?after=0", "", 401)
	a.signIn(false)
	is := func(after int64, want ...string) int64 {
		t.Helper()
		got, next := a.foldsAfter(after)
		if !slices.Equal(got, want) {
			t.Errorf("after %d: got %q, want %q", after, got, want)
		}
		return next
	}
	if body := a.call("GET", "/api/folds", "", 200).Body.String(); body != `{"folds":[],"cursor":0}` {
		t.Errorf("nothing collapsed: %s", body)
	}
	news, leave := a.store.WatchFolds()
	defer leave()
	told := func() bool {
		select {
		case <-news:
			return true
		default:
			return false
		}
	}
	// A browser that got no answer sends the same again.
	for i := range 2 {
		a.fold(200, vault.KeptFold{Entry: "note", Fold: vault.Fold{Section: "one", Turned: true}}, vault.KeptFold{Entry: "note", Fold: vault.Fold{Section: "two", Turned: true}})
		if told() != (i == 0) {
			t.Error("the devices hear of what changed, and of nothing else")
		}
	}
	seen := is(0, "note/one turned", "note/two turned")
	if again := is(seen); again != seen {
		t.Errorf("the cursor went from %d to %d without a change", seen, again)
	}
	// One that is as in the Markdown again is news only for those who can have it.
	a.fold(200, vault.KeptFold{Entry: "note", Fold: vault.Fold{Section: "one"}}, vault.KeptFold{Entry: "note", Fold: vault.Fold{Section: "unknown"}})
	is(seen, "note/one as it is")
	is(vault.NoFolds, "note/two turned")
	// This device asked when there was nothing yet, and can have heard of one after that.
	is(0, "note/two turned", "note/one as it is")
	// The server can have an older state than a device, after a backup was restored.
	if next := is(seen+100, "note/two turned"); next > seen+100 {
		t.Errorf("the cursor is %d", next)
	}

	a.fold(422, vault.KeptFold{Entry: "note"})
	a.fold(422, vault.KeptFold{Fold: vault.Fold{Section: "one"}})
	a.fold(422, vault.KeptFold{Entry: "note", Fold: vault.Fold{Section: strings.Repeat("a", 129)}})
	a.call("GET", "/api/folds?after=-1", "", 400)
}

func TestFoldsGoWithTheirNote(t *testing.T) {
	a := newApp(t)
	a.signIn(false)
	for i, op := range []vault.Operation{
		{Kind: "create", Path: "Trip.md", Text: "# One\n\ntext"},
		{Kind: "trash", BaseRevision: 1},
	} {
		op.EntityID, op.OpID, op.DeviceID, op.DeviceSequence = "trip", fmt.Sprintf("op-%d", i), "test", int64(i+1)
		if _, err := a.store.Apply(op); err != nil {
			t.Fatal(err)
		}
	}
	collapsed := vault.KeptFold{Entry: "trip", Fold: vault.Fold{Section: "one", Turned: true}}
	a.fold(200, collapsed)
	if got, _ := a.foldsAfter(0); len(got) != 1 {
		t.Fatalf("a note in the trash can come back: %q", got)
	}
	a.call("DELETE", "/api/trash", "", 200)
	// Another device didn't know yet.
	a.fold(200, collapsed)
	if got, _ := a.foldsAfter(0); len(got) != 0 {
		t.Errorf("there is still %q", got)
	}
}
