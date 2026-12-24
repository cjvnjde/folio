package ai

import (
	"net/http"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestTextFilesInAChat(t *testing.T) {
	turn := 0
	const trails = "\ufeffTrail;Km\r\nPeneda;12\r\nPico;9\r\n"
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		turn++
		last := in.Messages[len(in.Messages)-1].Content
		expect := func(parts ...string) {
			t.Helper()
			for _, part := range parts {
				if !strings.Contains(last, part) {
					t.Errorf("turn %d: no %q in %s", turn, part, last)
				}
			}
		}
		switch turn {
		case 1:
			sendTool(w, "1", "patch_note", `{"id":"trails.csv","edits":[{"expectedText":"\ufeffTrail;Km","replacement":"Name;Km"},{"expectedText":"Pico;9\r\n","replacement":"Pico;9\r\nGerês 🥾;7\r\n"}]}`)
		case 2:
			expect(`"path":"trails.csv"`)
			sendTool(w, "2", "read_asset", `{"id":"trails.csv"}`)
		case 3:
			// What it reads has its changes, and its next one builds on them.
			expect(`Name;Km\r\nPeneda;12\r\nPico;9\r\nGerês 🥾;7\r\n`)
			sendTool(w, "3", "duplicate_file", `{"sourceId":"trails.csv","path":"Copy.csv"}`)
		case 4:
			sendTool(w, "4", "patch_note", `{"id":"trails.csv","edits":[{"expectedText":"🥾;7","replacement":"🥾;8"},{"expectedText":"Peneda;12","replacement":"Peneda;13"}]}`)
		case 5:
			sendTool(w, "5", "patch_note", `{"id":"trails.csv","edits":[{"expectedText":"Peneda;12","replacement":"x"}]}`)
		case 6:
			expect("text_mismatch")
			sendTool(w, "6", "restore_version", `{"id":"trails.csv","revision":1}`)
		case 7:
			expect("not_saved")
			sendTool(w, "7", "patch_note", `{"id":"latin.csv","edits":[{"expectedText":"a","replacement":"b"}]}`)
		case 8:
			expect("not in UTF-8")
			sendTool(w, "8", "patch_note", `{"id":"photo.png","edits":[{"expectedText":"PNG","replacement":"b"}]}`)
		case 9:
			expect("no text that you can change")
			sendTool(w, "9", "patch_note", `{"id":"unused.json","edits":[{"expectedText":"1","replacement":"2"}]}`)
		case 10:
			sendTool(w, "10", "history", `{"id":"trails.csv"}`)
		case 11:
			expect(`"text":"Trail;Km\nMalcata;5\n"`)
			sendTool(w, "11", "read_asset", `{"id":"trails.csv","revision":1}`)
		case 12:
			// Its own changes are in no version yet.
			expect(`"text":"Trail;Km\nMalcata;5\n"`)
			sendTool(w, "12", "read_asset", `{"id":"trails.csv","revision":3}`)
		case 13:
			expect("no such version")
			sendTool(w, "13", "trash", `{"id":"unused.json","finalReply":"Done"}`)
		default:
			t.Error("unexpected round")
		}
	})
	addAsset(t, store, "trails", "trails.csv", []byte("Trail;Km\nMalcata;5\n"))
	if _, err := store.Apply(vault.Operation{Kind: "asset", OpID: "more", EntityID: "trails", DeviceID: "trails", DeviceSequence: 2, BaseRevision: 1, Path: "trails.csv", Data: []byte(trails)}); err != nil {
		t.Fatal(err)
	}
	addAsset(t, store, "latin", "latin.csv", []byte("a;\xe9\n"))
	addAsset(t, store, "photo", "photo.png", samplePNG)
	addAsset(t, store, "unused", "unused.json", []byte(`{"a":1}`))

	_, done := runEvents(t, mux, snapshot("run", "one two"))
	if done.Error != "" || done.Reply != "Done" || len(done.Edits) != 0 {
		t.Fatalf("%+v", done)
	}
	var kinds []string
	files := map[string]VaultAction{}
	for _, a := range done.Actions {
		kinds = append(kinds, string(a.Kind)+" "+a.Path)
		if a.Kind == ChangeKindEditFile {
			files[a.Path] = a
		}
	}
	copied, edited := strings.Index(strings.Join(kinds, "\n"), "Copy.csv"), strings.Index(strings.Join(kinds, "\n"), "edit_file trails.csv")
	if len(kinds) != 4 || len(files) != 2 || copied < 0 || copied > edited {
		t.Fatal(kinds)
	}
	// The places are those of the saved text in the browser, which has no byte order mark.
	saved := strings.TrimPrefix(trails, "\ufeff")
	for path, want := range map[string]string{
		"trails.csv": "Name;Km\r\nPeneda;13\r\nPico;9\r\nGerês 🥾;8\r\n",
		"Copy.csv":   "Name;Km\r\nPeneda;12\r\nPico;9\r\nGerês 🥾;7\r\n",
	} {
		text, at := "", 0
		for _, e := range files[path].Edits {
			if saved[e.From:e.To] != e.Expected {
				t.Fatalf("%s: %+v", path, e)
			}
			text, at = text+saved[at:e.From]+e.Replacement, e.To
		}
		if text += saved[at:]; text != want {
			t.Errorf("%s: %q", path, text)
		}
	}
	if a := files["trails.csv"]; a.Entry == nil || a.Entry.ID != "trails" || files["Copy.csv"].Entry != nil {
		t.Errorf("%+v", files)
	}
	// Nothing is saved before the browser does it.
	if e, _ := store.Lookup("trails"); e.Revision != 2 || e.Kind != vault.KindAsset {
		t.Errorf("%+v", e)
	}
}
