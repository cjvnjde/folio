package ai

import (
	"archive/zip"
	"bytes"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

// tripZip is an archive with a note, and a picture that it shows.
func tripZip(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	w := zip.NewWriter(&b)
	for _, one := range [][2]string{{"Trip 1a2b.md", "# Trip\n\n![](Trip%201a2b/map.png)\n"}, {"Trip 1a2b/map.png", string(pngOf(t, 8, 6))}} {
		f, err := w.Create(one[0])
		if err == nil {
			_, err = f.Write([]byte(one[1]))
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// The model takes out what the owner wants, to where it belongs. A picture is there at
// once, because no browser can get it out of the ZIP. A note is a change like any other, so
// the model can correct its links before the owner gets it.
func TestAZipInAChat(t *testing.T) {
	step := 0
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			if len(in.Files) != 1 || !in.Files[0].OnDemand || in.Files[0].LinkOnly {
				t.Errorf("%+v", in.Files)
			}
			sendTool(w, "1", "read_asset", `{"id":"assets/Export.zip"}`)
		case 2:
			if got := in.results()[0]; !strings.Contains(got, `"path":"assets/Export.zip/Trip 1a2b/map.png"`) || !strings.Contains(got, "duplicate_file") {
				t.Error(got)
			}
			sendCalls(w, []toolCall{
				toolCallOf("2", "duplicate_file", `{"sourceId":"assets/Export.zip/Trip 1a2b/map.png","path":"Trips/assets/map.png"}`),
				toolCallOf("3", "duplicate_file", `{"sourceId":"assets/Export.zip/Trip 1a2b.md","path":"Trips/Trip.md"}`),
				toolCallOf("4", "patch_note", `{"id":"Trips/Trip.md","edits":[{"expectedText":"Trip%201a2b/map.png","replacement":"assets/map.png"}]}`),
				toolCallOf("5", "attach_file", `{"id":"Main.md","fileId":"Trips/assets/map.png","embed":true}`),
			})
		default:
			if got := in.results(); !strings.Contains(got[2], `"linksIntoZip":[{"link":"Trip%201a2b/map.png"`) || slices.ContainsFunc(got[1:], func(r string) bool { return strings.Contains(r, `"code"`) }) {
				t.Error(got)
			}
			sendChunks(w, "It is there.")
		}
	})
	addAsset(t, store, "zip", "assets/Export.zip", tripZip(t))
	q := snapshot("run", "one two")
	q.AutoIDs = []string{"zip"}
	_, final := runEvents(t, mux, q)
	if final.Error != "" || len(final.Edits) != 1 || !strings.Contains(final.Edits[0].Replacement, "![map.png](Trips/assets/map.png)") {
		t.Fatalf("%+v", final)
	}
	if len(final.Actions) != 1 || final.Actions[0].Kind != ChangeKindCreateNote || final.Actions[0].Path != "Trips/Trip.md" || *final.Actions[0].Text != "# Trip\n\n![](assets/map.png)\n" {
		t.Errorf("%+v", final.Actions)
	}
	if !bytes.Equal(contentOf(t, store, "Trips/assets/map.png"), pngOf(t, 8, 6)) {
		t.Error("another picture")
	}
	// The cleanup keeps a file that only the chat names.
	saved, _ := at(store, "Trips/assets/map.png")
	if one := final.Activity[1]; one.Kind != ActivityKindWrite || one.Path != saved.Path || one.Saved != saved.ID {
		t.Errorf("%+v", final.Activity)
	}
	if one := final.Activity[2]; one.Path != "Trips/Trip.md" || one.Saved != "" {
		t.Errorf("%+v", final.Activity)
	}
}

func TestAFileComesOutOfAZipOnce(t *testing.T) {
	var asked atomic.Int32
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch asked.Add(1) {
		case 1:
			sendCalls(w, []toolCall{
				toolCallOf("1", "duplicate_file", `{"sourceId":"assets/Export.zip/Trip 1a2b/map.png","path":"assets/map.png"}`),
				toolCallOf("2", "duplicate_file", `{"sourceId":"assets/Export.zip/Trip 1a2b.md","path":"Trip.md"}`),
			})
		case 2:
			close(waiting)
			<-r.Context().Done()
		default:
			sendChunks(w, "Done.")
		}
	})
	addAsset(t, store, "zip", "assets/Export.zip", tripZip(t))
	call(t, mux, "POST", "/api/ai/runs", snapshot("run", "one two"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	final := followed(t, fresh, "run")
	if final.Reply != "Done." || len(final.Actions) != 1 || final.Actions[0].Path != "Trip.md" {
		t.Errorf("%+v", final)
	}
	if list := files(store); !slices.Equal(list, []string{"assets/Export.zip", "assets/map.png"}) {
		t.Error(list)
	}
}
