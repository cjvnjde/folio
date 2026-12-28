package ai

import (
	"bytes"
	"image"
	"image/png"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

// somePicture is a PNG that is larger than an icon.
func somePicture(t *testing.T) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := png.Encode(&out, image.NewNRGBA(image.Rect(0, 0, 400, 400))); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func isIcon(data []byte) bool {
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	return err == nil && cfg.Width == 192 && cfg.Height == 192
}

// iconRequest has a word that brings the topic with set_icon.
func iconRequest(id string) RunRequest {
	q := snapshot(id, "one two")
	q.Prompt = "Change the icons"
	return q
}

func TestIconsAreForTheBrowser(t *testing.T) {
	_, store, mux := fixture(t, script(t,
		`set_icon {"id":"Main.md","emoji":"🚀"}`,
		`set_icon {"id":"🚀 Main.md","image":"photo.png"}`,
		`set_icon {"id":"Other.md","emoji":"🌊"}`,
		`create_note {"path":"New.md","text":"new"}`,
		`set_icon {"id":"New.md","image":"photo.png"}`,
		`move_entry {"id":"New.md","path":"Trips/Newer.md"}`,
		`create_note {"path":"Gone.md","text":""}`,
		`set_icon {"id":"Gone.md","image":"photo.png"}`,
		`trash {"id":"Gone.md"}`,
		`set_icon {"id":"Extra.md","remove":true}`,
	))
	addAsset(t, store, "photo", "photo.png", somePicture(t))
	addAsset(t, store, "icon", vault.IconPath("extra"), []byte("old"))
	_, final := runEvents(t, mux, iconRequest("icons"))
	if final.Error != "" {
		t.Fatal(final.Error)
	}
	// The last icon of a note counts, and an emoji is a part of its name.
	var moves, icons []string
	for _, a := range final.Actions {
		switch a.Kind {
		case ChangeKindMove:
			moves = append(moves, a.Path+" > "+a.To)
		case ChangeKindIcon:
			icons = append(icons, a.Path)
			if removed := a.Path == "Extra.md"; removed != (len(a.Picture) == 0) || !removed && !isIcon(a.Picture) {
				t.Errorf("%s has a picture of %d bytes", a.Path, len(a.Picture))
			}
		}
	}
	slices.Sort(icons)
	if got := strings.Join(moves, ", "); got != "Main.md > 🚀 Main.md, 🚀 Main.md > Main.md, Other.md > 🌊 Other.md" {
		t.Error(got)
	}
	if got := strings.Join(icons, ", "); got != "Extra.md, Main.md, Trips/Newer.md" {
		t.Error(got)
	}
	if one := final.Activity[0]; one.Text != "Changed the icon of" || one.Path != "🚀 Main.md" {
		t.Errorf("%+v", one)
	}
}

func TestIconsAreSavedWithoutABrowser(t *testing.T) {
	s, store, mux := fixture(t, script(t,
		`set_icon {"id":"Main.md","image":"photo.png"}`,
		`set_icon {"id":"Other.md","emoji":"🌊"}`,
		`create_note {"path":"New.md","text":"new"}`,
		`set_icon {"id":"New.md","image":"photo.png"}`,
	))
	s.takeTimeout = time.Millisecond
	addAsset(t, store, "photo", "photo.png", somePicture(t))
	addAsset(t, store, "icon", vault.IconPath("other"), []byte("old"))
	if _, final := runEvents(t, mux, iconRequest("icons")); final.Error != "" {
		t.Fatal(final.Error)
	}
	eventually(t, "nothing was saved", func() bool { return outcomes(t, s, "icons") != outcomePending })
	if got := outcomes(t, s, "icons"); got != OutcomeApplied {
		t.Fatal(got)
	}
	for _, path := range []string{"Main.md", "New.md"} {
		e, ok := s.at(vault.IconPath(read(t, store, path).ID))
		if data, err := s.contentOf(e, 0); !ok || err != nil || !isIcon(data) {
			t.Errorf("%s has no icon: %v", path, err)
		}
	}
	if _, ok := s.at(vault.IconPath("other")); ok || read(t, store, "🌊 Other.md").ID != "other" {
		t.Error("the picture stands before the emoji")
	}
	if e, _ := store.Lookup("photo"); e.Path != "photo.png" || e.Revision != 1 {
		t.Errorf("%+v", e)
	}
}

func TestIconsThatDoNotWork(t *testing.T) {
	calls := []string{
		`{"id":"Main.md"}`,
		`{"id":"Main.md","emoji":"🚀","remove":true}`,
		`{"id":"Main.md","emoji":"rocket"}`,
		`{"id":"Main.md","emoji":"🚀🚀"}`,
		`{"id":"Main.md","image":"nothing.png"}`,
		`{"id":"Main.md","image":"data.csv"}`,
		`{"id":"Main.md","image":"Other.md"}`,
		`{"id":"data.csv","emoji":"🚀"}`,
	}
	want := []string{"invalid_arguments", "invalid_arguments", "invalid_arguments", "invalid_arguments", "not_found", "unsupported", "unsupported", "unsupported"}
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		var results []string
		for _, m := range in.Messages {
			if m.Role == "tool" {
				results = append(results, m.Content)
			}
		}
		if n := len(results); n > 0 && !strings.Contains(results[n-1], want[n-1]) {
			t.Errorf("%s: %s", calls[n-1], results[n-1])
		}
		if len(results) == len(calls) {
			sendChunks(w, "ok")
			return
		}
		sendTool(w, "c", "set_icon", calls[len(results)])
	})
	addAsset(t, store, "data", "data.csv", []byte("a,b\n1,2\n"))
	if _, final := runEvents(t, mux, iconRequest("wrong")); final.Error != "" || len(final.Actions) > 0 {
		t.Fatalf("%+v", final)
	}
}
