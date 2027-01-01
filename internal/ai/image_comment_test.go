package ai

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

const catLink = `![Cat](Files/My%20cat.png "Mine")`

// onCat puts a picture into the note, with a comment on it.
func onCat(t *testing.T, store *vault.Store, prompt string) RunRequest {
	t.Helper()
	addAsset(t, store, "cat", "Files/My cat.png", pngOf(t, 8, 6))
	text := "zero " + catLink + " end"
	if _, err := store.Apply(vault.Operation{Kind: "edit", OpID: "cat", EntityID: "main", DeviceID: "cat", DeviceSequence: 1, BaseRevision: 1, BaseText: new("one two"), Text: text}); err != nil {
		t.Fatal(err)
	}
	discuss(t, store, vault.Thread{ID: "on-cat", From: 5, To: 5 + len(catLink), Quote: catLink, Messages: []vault.Message{
		{ID: "1", Author: "user", Text: "I like hats."}, {ID: "2", Author: "ai", Text: "Me too."}, {ID: "3", Author: "user", Text: prompt},
	}})
	cat, err := store.Read("cat")
	if err != nil {
		t.Fatal(err)
	}
	q := snapshot("about-cat", text)
	q.Prompt, q.ThreadID, q.BaseRevision = prompt, "on-cat", 2
	q.Selection = &Selection{From: 5, To: 5 + len(catLink), Quote: catLink}
	q.Picture = &CommentPicture{ID: "cat", Hash: cat.Hash}
	return q
}

func discuss(t *testing.T, store *vault.Store, thread vault.Thread) {
	t.Helper()
	doc, err := store.Read("main")
	if err != nil {
		t.Fatal(err)
	}
	thread.DocumentID, thread.Status = "main", vault.ThreadStatusOpen
	if _, err := store.Apply(vault.Operation{OpID: "on-" + thread.ID, DeviceID: "on-" + thread.ID, DeviceSequence: 1, EntityID: "main", Kind: "thread", BaseRevision: doc.Revision, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
}

func TestTheAssistantSeesThePictureOfAComment(t *testing.T) {
	asked := 0
	var s *Service
	s, store, mux := studioFixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		asked++
		last := in.Messages[len(in.Messages)-1]
		if len(last.Pictures) != 1 || last.Pictures[0] != dataURL("image/png", pngOf(t, 8, 6)) {
			t.Error("no picture", len(last.Pictures))
		}
		p := in.Picture
		if p == nil || p.Width != 8 || p.Height != 6 || !strings.Contains(p.Labels, "15 units of x per character and 48 units of y") || len(p.Marks) != 1 || p.Marks[0].Text != "Old label" {
			t.Errorf("%+v", p)
		}
		if in.Instruction != "Which color?" || len(in.History) != 2 || *in.Editable.Text != catLink {
			t.Errorf("%+v", in.input)
		}
		for name, want := range map[string]bool{
			"draw_on_image": true, "resize_block": true, "read": true, "edit_image": s.Config().ImageModel != "",
			"patch_note": true, "attach_file": true, "create_note": true, "make_picture": false,
		} {
			if in.offers(name) != want {
				t.Errorf("%s: %v", name, !want)
			}
		}
		sendChunks(w, "Black.")
	}, nil)
	q := onCat(t, store, "Which color?")
	q.Picture.Marks = []PlacedMark{{ID: 1, Kind: "text", Color: "red", To: Point{120, 40}, Text: "Old label"}}
	if _, final := runEvents(t, mux, q); final.Reply != "Black." || len(final.Edits) > 0 {
		t.Fatalf("%+v", final)
	}
	s.config.ImageModel = ""
	q.ID = "without-model"
	if _, final := runEvents(t, mux, q); final.Reply != "Black." {
		t.Fatalf("%+v", final)
	}

	addAsset(t, store, "dog", "dog.png", pngOf(t, 8, 6))
	discuss(t, store, vault.Thread{ID: "words", From: 0, To: 4, Quote: "zero", Messages: []vault.Message{{ID: "1", Author: "user", Text: "Why?"}}})
	for id, change := range map[string]func(*RunRequest){
		"another-version": func(q *RunRequest) { q.Picture.Hash = "stale" },
		"another-picture": func(q *RunRequest) {
			dog, _ := store.Read("dog")
			q.Picture.ID, q.Picture.Hash = "dog", dog.Hash
		},
		"not-in-the-passage": func(q *RunRequest) {
			q.ThreadID, q.Selection = "words", &Selection{From: 0, To: 4, Quote: "zero"}
		},
	} {
		other := q
		other.ID, other.Picture = id, new(*q.Picture)
		change(&other)
		call(t, mux, "POST", "/api/ai/runs", other, 409)
	}
	for _, change := range []func(*RunRequest){
		func(q *RunRequest) { q.Picture.Marks = []PlacedMark{{ID: 7, Kind: "line"}} },
		func(q *RunRequest) { q.Picture.Marks = []PlacedMark{{ID: 1, Kind: "line", Color: "#12345"}} },
		func(q *RunRequest) { q.Picture.Hash = "" },
		func(q *RunRequest) { q.ThreadID, q.Selection = "", nil },
	} {
		other := q
		other.ID, other.Picture = "invalid", new(*q.Picture)
		change(&other)
		call(t, mux, "POST", "/api/ai/runs", other, 400)
	}
	if asked != 2 {
		t.Error("asked about something that can't be", asked)
	}
}

// The owner asks for a change and closes the app.
func TestAChangedPictureComesWithoutABrowser(t *testing.T) {
	cat, hat := pngOf(t, 8, 6), pngOf(t, 9, 6)
	s, store, mux := studioFixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		sendTool(w, "1", "edit_image", `{"prompt":"Add a red hat and keep all else.","finalReply":"It has a hat now."}`)
	}, func(prompt string, source []byte) []byte {
		if prompt != "Add a red hat and keep all else." || string(source) != string(cat) {
			t.Error("painted something else", prompt)
		}
		return hat
	})
	s.takeTimeout = time.Millisecond
	q := onCat(t, store, "Add a hat")
	_, final := runEvents(t, mux, q)
	const links = "[Original image](Files/My%20cat.png) · [Edited copy](assets/Edited%20image.png)"
	if final.Reply != "It has a hat now.\n\n"+links || len(final.Cost) != 2 {
		t.Fatalf("%+v", final)
	}
	const now = `![Cat](assets/Edited%20image.png "Mine")`
	eventually(t, "nothing was saved", func() bool { return read(t, store, "Main.md").Text == "zero "+now+" end" })
	eventually(t, "no answer", func() bool { return len(read(t, store, "Main.md").Threads[0].Messages) == 4 })
	thread := read(t, store, "Main.md").Threads[0]
	if thread.Quote != now || thread.Status != vault.ThreadStatusOpen || thread.Messages[3].Text != final.Reply {
		t.Errorf("%+v", thread)
	}
	if e, ok := at(store, "Files/My cat.png"); !ok || e.Revision != 1 {
		t.Error("the original changed")
	}
	if got := string(call(t, mux, "GET", "/api/files/main/chat/edits", nil, 200)); got != "{}" {
		t.Error("a picture has changes to compare:", got)
	}
}

func TestARestartKeepsAChangedPicture(t *testing.T) {
	step, painted := 0, 0
	waiting := make(chan struct{})
	s, store, mux := studioFixture(t, func(w http.ResponseWriter, r *http.Request, _ providerInput) {
		switch step++; step {
		case 1:
			sendTool(w, "1", "edit_image", `{"prompt":"Add a hat"}`)
		case 2:
			close(waiting)
			<-r.Context().Done()
		default:
			sendChunks(w, "Done.")
		}
	}, func(string, []byte) []byte {
		painted++
		return pngOf(t, 9, 6)
	})
	call(t, mux, "POST", "/api/ai/runs", onCat(t, store, "Add a hat"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	final := followed(t, fresh, "about-cat")
	if painted != 1 || len(final.Edits) != 1 || final.Edits[0].Replacement != "assets/Edited%20image" || !strings.HasPrefix(final.Reply, "Done.\n\n[Original image]") {
		t.Fatalf("painted %d times: %+v", painted, final)
	}
}

func TestDrawingNeedsABrowser(t *testing.T) {
	s, store, mux := studioFixture(t, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
		sendTool(w, "1", "draw_on_image", `{"marks":[{"kind":"arrow","color":"#1D7874","size":"thick","points":[{"x":500,"y":500},{"x":-4,"y":1002.5}]}],"remove":[1],"finalReply":"There."}`)
	}, nil)
	q := onCat(t, store, "Point at the corner")
	q.Picture.Marks = []PlacedMark{{ID: 1, Kind: "line", Color: "#ef7a45"}}
	_, final := runEvents(t, mux, q)
	if len(final.Edits) != 1 || final.Edits[0].Draw == nil || final.Edits[0].Expected != catLink || final.Edits[0].From != 5 || final.Reply != "There." {
		t.Fatalf("%+v", final)
	}
	if mark := final.Edits[0].Draw.Marks[0]; mark.Points[1] != (Point{0, 1000}) || mark.Color != "#1D7874" {
		t.Errorf("outside of the picture or in another color: %+v", mark)
	}
	if _, err := s.saveChanges(q.ID); err != nil {
		t.Fatal(err)
	}
	doc := read(t, store, "Main.md")
	if said := doc.Threads[0].Messages; !strings.Contains(doc.Text, catLink) || !strings.HasSuffix(said[len(said)-1].Text, "while its note is open.") {
		t.Errorf("%s %+v", doc.Text, said)
	}
}

func TestChangesOfAPictureTogether(t *testing.T) {
	s, store, _ := studioFixture(t, nil, func(string, []byte) []byte { return pngOf(t, 9, 6) })
	const draw, edit = `{"marks":[{"kind":"line","points":[{"x":1,"y":1},{"x":9,"y":9}]}]}`, `{"prompt":"Add a hat"}`
	const patch = `{"id":"Main.md","edits":[{"expectedText":"zero","replacement":"0"}]}`
	q := onCat(t, store, "Change it")
	for _, calls := range [][3]string{
		{"draw_on_image", draw, "edit_image " + edit}, {"edit_image", edit, "draw_on_image " + draw},
		{"draw_on_image", draw, "patch_note " + patch}, {"patch_note", patch, "draw_on_image " + draw},
	} {
		w := prepared(t, s, q)
		w.studio = s.studio()
		if got := use(t, w, calls[0], calls[1]); strings.Contains(got, "error") {
			t.Fatal(calls, got)
		}
		name, args, _ := strings.Cut(calls[2], " ")
		if got := use(t, w, name, args); !strings.Contains(got, "mixed_changes") {
			t.Error(calls, got)
		}
		if edits, _ := w.proposal(); len(edits) != 1 {
			t.Errorf("%v %+v", calls, edits)
		}
	}
	// A new size goes with both, in any order, and marks can come in several calls.
	for _, calls := range [][]string{
		{"draw_on_image", "resize_block"}, {"resize_block", "draw_on_image", "draw_on_image"},
		{"edit_image", "resize_block"}, {"resize_block", "edit_image"},
	} {
		w := prepared(t, s, q)
		w.studio = s.studio()
		link := func() string {
			return strings.TrimSuffix(strings.TrimPrefix(w.drafts["main"].Text, "zero "), " end")
		}
		marks := 0
		for _, name := range calls {
			args := map[string]string{
				"draw_on_image": draw, "edit_image": edit, "resize_block": fmt.Sprintf(`{"id":"Main.md","expectedText":%q,"height":450}`, link()),
			}[name]
			if got := use(t, w, name, args); strings.Contains(got, `"error"`) {
				t.Fatal(calls, got)
			}
			if name == "draw_on_image" {
				marks++
			}
		}
		block := link()
		edits, _ := w.proposal()
		if len(edits) != 2 || edits[1].Layout == nil || edits[1].Expected != block || edits[1].From != 5 {
			t.Fatalf("%v %+v", calls, edits)
		}
		if first := edits[0]; marks > 0 && (first.Draw == nil || len(first.Draw.Marks) != marks) || marks == 0 && first.Expected == first.Replacement {
			t.Errorf("%v %+v", calls, first)
		}
	}
}

func TestMarksThatCannotBeDrawn(t *testing.T) {
	s, store, _ := studioFixture(t, nil, nil)
	q := onCat(t, store, "Draw")
	q.Picture.Marks = []PlacedMark{{ID: 1, Kind: "line"}}
	for _, args := range []string{
		`{"marks":[]}`,
		`{"marks":[],"remove":[2]}`,
		`{"marks":[],"remove":[1,1]}`,
		`{"marks":[{"kind":"image","points":[{"x":1,"y":1},{"x":2,"y":2}]}]}`,
		`{"marks":[{"kind":"line","points":[{"x":1,"y":1}]}]}`,
		`{"marks":[{"kind":"rect","points":[{"x":1,"y":1},{"x":1,"y":1}]}]}`,
		`{"marks":[{"kind":"pen","color":"url(#x)","points":[{"x":1,"y":1},{"x":2,"y":2}]}]}`,
		`{"marks":[{"kind":"pen","color":"#12345","points":[{"x":1,"y":1},{"x":2,"y":2}]}]}`,
		`{"marks":[{"kind":"text","text":" ","points":[{"x":1,"y":1}]}]}`,
		`{"marks":[{"kind":"line","text":"no","points":[{"x":1,"y":1},{"x":2,"y":2}]}]}`,
		`{"marks":[{"kind":"line","src":"x","points":[{"x":1,"y":1},{"x":2,"y":2}]}]}`,
	} {
		w := prepared(t, s, q)
		if got := use(t, w, "draw_on_image", args); !strings.Contains(got, "invalid_arguments") {
			t.Errorf("%s: %s", args, got)
		}
		if edits, _ := w.proposal(); len(edits) > 0 {
			t.Errorf("%s: %+v", args, edits)
		}
	}
	w := prepared(t, s, q)
	if got := use(t, w, "draw_on_image", `{"marks":[{"kind":"arrow","text":"Here","points":[{"x":1,"y":1},{"x":90,"y":1}]}]}`); !strings.Contains(got, "My cat.png") {
		t.Error(got)
	}
}
