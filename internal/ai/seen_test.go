package ai

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	"folio/internal/tools"
	"folio/internal/vault"
)

// eye is a provider that keeps the messages of each request as they came.
type eye struct {
	raw    [][]jsontext.Value
	seen   []providerInput
	answer func(w http.ResponseWriter, in providerInput) // or "ok"
}

func eyeFixture(t *testing.T) (*eye, *Service, *vault.Store, http.Handler) {
	t.Helper()
	p := &eye{}
	s, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		var raw struct {
			Messages []jsontext.Value `json:"messages"`
		}
		var in providerInput
		if json.Unmarshal(data, &raw) != nil || json.Unmarshal(data, &in) != nil {
			t.Error("malformed request")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if in.Messages[0].Content == titlePolicy {
			sendChunks(w, "Title")
			return
		}
		in.latest()
		p.raw, p.seen = append(p.raw, raw.Messages), append(p.seen, in)
		if p.answer != nil {
			p.answer(w, in)
			return
		}
		sendChunks(w, "ok")
	})
	return p, s, store, mux
}

// goesOn checks that the last request starts with exactly what the one before it had.
func (p *eye) goesOn(t *testing.T, name string) {
	t.Helper()
	a, b := p.raw[len(p.raw)-2], p.raw[len(p.raw)-1]
	if len(b) <= len(a) || !slices.EqualFunc(a, b[:len(a)], func(x, y jsontext.Value) bool { return bytes.Equal(x, y) }) {
		t.Errorf("%s: the provider has to read it all again\n%.1500s\n%.1500s", name, a, b)
	}
}

// pictures are how many the last request has in each message that has some.
func (p *eye) pictures() (counts []int) {
	for _, m := range p.seen[len(p.seen)-1].Messages {
		if len(m.Pictures) > 0 {
			counts = append(counts, len(m.Pictures))
		}
	}
	return counts
}

func ask(t *testing.T, mux http.Handler, id, prompt string, files ...string) {
	t.Helper()
	q := inOwnChat(id, "chat", prompt)
	q.ContextIDs = files
	if _, e := runEvents(t, mux, q); e.Error != "" {
		t.Fatalf("%s: %s", id, e.Error)
	}
}

// kept is how many pictures the database has.
func (s *Service) kept(t *testing.T) (pictures int) {
	t.Helper()
	if err := s.db.QueryRow(`SELECT count(*) FROM ai_pictures`).Scan(&pictures); err != nil {
		t.Fatal(err)
	}
	return pictures
}

func TestPicturesStayInTheChat(t *testing.T) {
	p, s, store, mux := eyeFixture(t)
	addAsset(t, store, "photo", "photo.png", samplePNG)
	addAsset(t, store, "chart", "chart.png", pngOf(t, 3, 2))
	p.answer = func(w http.ResponseWriter, in providerInput) {
		if in.Instruction == "Compare" && in.Messages[len(in.Messages)-1].Role == "user" && len(in.Messages[len(in.Messages)-1].Pictures) == 0 {
			sendTool(w, "look", "read_asset", `{"id":"chart.png"}`)
			return
		}
		sendChunks(w, "ok")
	}
	ask(t, mux, "first", "What is this?", "photo")
	ask(t, mux, "second", "Compare")
	p.goesOn(t, "a look at another picture")
	if got := p.pictures(); !slices.Equal(got, []int{1, 1}) {
		t.Fatalf("%v", got)
	}
	photo, chart := dataURL("image/png", samplePNG), dataURL("image/png", pngOf(t, 3, 2))

	// The chat has what the model saw, and not what the file is now.
	if _, err := store.Apply(vault.Operation{Kind: "asset", OpID: "newer", EntityID: "photo", DeviceID: "photo", DeviceSequence: 2, BaseRevision: 1, Path: "photo.png", Data: pngOf(t, 9, 9)}); err != nil {
		t.Fatal(err)
	}
	ask(t, mux, "third", "And then?")
	p.goesOn(t, "the next message")
	s, mux = restarted(t, s, store)
	ask(t, mux, "fourth", "Go on")
	p.goesOn(t, "after a restart")

	// Without the cache of the provider too.
	s.warm = 0
	ask(t, mux, "fifth", "After a while")
	var all []string
	for _, m := range p.seen[len(p.seen)-1].Messages {
		all = append(all, m.Pictures...)
	}
	if !slices.Equal(all, []string{photo, chart}) {
		t.Errorf("%d pictures: %.300v", len(all), all)
	}
	if text := p.seen[len(p.seen)-1].Messages[1].Content; !strings.Contains(text, `"imageNames":["photo.png"]`) {
		t.Errorf("nobody knows what it is: %s", text)
	}
	ask(t, mux, "sixth", "And again")
	p.goesOn(t, "from then on")
	if n := s.kept(t); n != 2 {
		t.Errorf("%d copies", n)
	}
}

func TestTheSamePictureGoesOnce(t *testing.T) {
	p, _, store, mux := eyeFixture(t)
	addAsset(t, store, "photo", "photo.png", samplePNG)
	addAsset(t, store, "chart", "chart.png", pngOf(t, 3, 2))
	ask(t, mux, "first", "What is this?", "photo")
	ask(t, mux, "second", "And now?", "chart", "photo")
	if got := p.pictures(); !slices.Equal(got, []int{1, 1}) {
		t.Errorf("%v", got)
	}
	last := p.seen[len(p.seen)-1]
	if text := last.Messages[len(last.Messages)-1].Content; !strings.Contains(text, `"imageNames":["chart.png"],"imagesInEarlierMessages":["photo.png"]`) {
		t.Error(text)
	}
}

// What a message only refers to has to come back when a summary takes the earlier one away.
func TestWhatIsNotRepeatedComesBack(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addAsset(t, store, "photo", "photo.png", samplePNG)
	addNotes(t, store, map[string]string{"Long.md": strings.Repeat("A long line. ", 200)})
	q := inOwnChat("again", "chat", "And now?")
	q.ContextIDs = []string{"photo", "Long-md"}
	w := prepared(t, s, q)
	w.in.Omissions = append(w.in.Omissions, "Something else.")
	earlier, err := w.transcript()
	if err != nil {
		t.Fatal(err)
	}
	texts := len(w.in.ReadOnly)
	w.earlier = []turn{{transcript: earlier}}
	for range 2 {
		w.withoutRepeats()
		if len(w.media)+len(w.in.Images)+len(w.in.ReadOnly) != 0 || !slices.Equal(w.in.Repeated, []string{"photo.png"}) || len(w.in.Omissions) != 2 {
			t.Errorf("sent again: %d pictures, %+v", len(w.media), w.in)
		}
	}
	w.earlier[0].summary = "There was a picture."
	w.withoutRepeats()
	if len(w.media) != 1 || !slices.Equal(w.in.Images, []string{"photo.png"}) || texts == 0 || len(w.in.ReadOnly) != texts || w.in.Repeated != nil || len(w.in.Omissions) != 1 {
		t.Errorf("nothing has it now: %d pictures, %+v", len(w.media), w.in)
	}
}

func TestAStoppedAnswerKeepsItsPicture(t *testing.T) {
	p, s, store, mux := triedTwice(t)
	addAsset(t, store, "photo", "photo.png", samplePNG)
	q := inOwnChat("second", "chat", "Look into it")
	q.ContextIDs = []string{"photo"}
	stopAt(t, s, mux, q, "So far I ")
	if s.kept(t) != 1 {
		t.Fatal("no copy")
	}
	for _, id := range []string{"third", "fourth"} {
		ask(t, mux, id, "Go on")
		last := p.seen[len(p.seen)-1]
		if got := last.Messages[3].Pictures; len(got) != 1 || got[0] != dataURL("image/png", samplePNG) {
			t.Errorf("%s: %.200v in %s", id, got, last.said())
		}
	}
	if s.kept(t) != 1 {
		t.Error("the turn has it now")
	}
}

func TestPicturesOfAWholeChatHaveALimit(t *testing.T) {
	p, s, store, mux := eyeFixture(t)
	picture := make([]byte, 2<<20)
	copy(picture, "\x89PNG\r\n\x1a\n")
	var files [3][]string
	for i := range 11 {
		id := fmt.Sprint("picture-", i)
		picture[100] = byte(i)
		addAsset(t, store, id, id+".png", picture)
		files[i/4] = append(files[i/4], id)
	}
	for i, want := range [][]int{{4}, {4, 4}, {4, 3}} {
		ask(t, mux, fmt.Sprint("turn-", i), "Look", files[i]...)
		if got := p.pictures(); !slices.Equal(got, want) {
			t.Errorf("message %d: %v, want %v", i, got, want)
		}
	}
	if text := p.seen[2].Messages[1].Content; !strings.Contains(text, `"imageNames":["picture-0.png"`) || !strings.Contains(text, `"pictures":"Not shown any more`) || !strings.Contains(text, `"instruction":"Look"`) {
		t.Error(text)
	}
	if n := s.kept(t); n != 7 {
		t.Errorf("%d copies", n)
	}
	ask(t, mux, "next", "And then?")
	p.goesOn(t, "after the oldest are gone")
}

func TestAModelThatCannotSeeGoesOnWithTheChat(t *testing.T) {
	p, _, store, mux := eyeFixture(t)
	addAsset(t, store, "photo", "photo.png", samplePNG)
	refusals := 0
	p.answer = func(w http.ResponseWriter, in providerInput) {
		if in.Model == "other-model" && len(p.pictures()) > 0 {
			refusals++
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, `{"error":{"code":404,"message":"No endpoints found that support image input"}}`)
			return
		}
		sendChunks(w, "ok")
	}
	ask(t, mux, "first", "What is this?", "photo")
	q := inOwnChat("second", "chat", "Say it shorter")
	q.Model = "other-model"
	if _, e := runEvents(t, mux, q); e.Error != "" || refusals != 1 {
		t.Fatalf("%d refusals, %+v", refusals, e)
	}
	if text := p.seen[len(p.seen)-1].Messages[1].Content; !strings.Contains(text, "can't see pictures") {
		t.Error(text)
	}
	ask(t, mux, "third", "Look again")
	if got := p.pictures(); !slices.Equal(got, []int{1}) {
		t.Errorf("a model that sees lost it: %v", got)
	}
}

func TestASummaryByAModelThatCannotSee(t *testing.T) {
	p, s, store, mux := eyeFixture(t)
	addAsset(t, store, "photo", "photo.png", samplePNG)
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 100_000}, {ID: "other-model", Window: 24_000}})
	p.answer = func(w http.ResponseWriter, in providerInput) {
		switch {
		case in.Model == "other-model" && len(p.pictures()) > 0:
			w.WriteHeader(http.StatusNotFound)
		case in.Messages[0].Content == compactPolicy:
			sendChunks(w, "There was a photo.")
		default:
			sendChunks(w, "ok"+strings.Repeat(" word", 10_000))
		}
	}
	ask(t, mux, "first", "What is this?", "photo")
	q := inOwnChat("second", "chat", "Say it shorter")
	q.Model = "other-model"
	if _, e := runEvents(t, mux, q); e.Error != "" {
		t.Fatalf("%+v", e)
	}
	if text := p.seen[len(p.seen)-1].Messages[1].Content; !strings.Contains(text, `"summary":"There was a photo."`) {
		t.Errorf("%.300s", text)
	}
}

func TestCopiesOfPicturesGoWithTheChat(t *testing.T) {
	_, s, store, mux := eyeFixture(t)
	addAsset(t, store, "photo", "photo.png", samplePNG)
	addAsset(t, store, "chart", "chart.png", pngOf(t, 3, 2))
	ask(t, mux, "first", "What is this?", "photo", "chart")
	q := snapshot("note", "one two")
	q.ConversationID, q.ContextIDs = "of-the-note", []string{"photo"}
	if _, e := runEvents(t, mux, q); e.Error != "" {
		t.Fatal(e.Error)
	}
	if n := s.kept(t); n != 2 {
		t.Errorf("%d copies", n)
	}
	call(t, mux, "DELETE", "/api/ai/chats/chat", nil, 204)
	if n := s.kept(t); n != 1 {
		t.Errorf("%d copies, and one chat still has one", n)
	}
	// This is what happens when a note is deleted for good.
	if _, err := s.db.Exec(`DELETE FROM ai_turns WHERE document_id IN ('main')`); err != nil {
		t.Fatal(err)
	}
	if n := s.kept(t); n != 0 {
		t.Errorf("%d copies that nobody has", n)
	}
}

func TestFewerPicturesCapsToolPicturesWithoutEvictingUserPhotos(t *testing.T) {
	_, s, _, _ := eyeFixture(t)
	userMsg := message{
		Role: "user",
		Content: []contentPart{
			textPart(`{"instruction":"scan these"}`),
			imagePart("image/png", samplePNG),
			imagePart("image/png", samplePNG),
		},
	}
	w := &work{
		earlier: []turn{{id: "t1", transcript: []message{userMsg}}},
	}
	// Add 14 small tool pictures across earlier steps and 2 in the latest step
	// (well under shownBytes = 20 MiB, but over maxShownToolPictures = 12).
	for i := range 8 {
		w.toolHistory = append(w.toolHistory,
			message{Role: "assistant", ToolCalls: []toolCall{toolCallOf(fmt.Sprintf("c%d", i), "lookup", `{}`)}},
			message{Role: "tool", ToolCallID: fmt.Sprintf("c%d", i), Content: `{"ok":true}`},
		)
		w.show([]tools.Media{
			{Path: fmt.Sprintf("Picture p-%d-0", i), Type: "image/png", Data: samplePNG},
			{Path: fmt.Sprintf("Picture p-%d-1", i), Type: "image/png", Data: samplePNG},
		})
	}

	if err := s.fewerPictures(t.Context(), w); err != nil {
		t.Fatal(err)
	}
	// User's 2 uploaded photos must stay untouched.
	if got := len(w.earlier[0].transcript[0].pictures()); got != 2 {
		t.Fatalf("expected user photos untouched (2), got %d", got)
	}
	// Remaining visible tool pictures must be capped down to enoughToolPictures (6),
	// and the latest step's 2 pictures must still be visible.
	visible := 0
	for _, m := range w.toolHistory {
		visible += len(m.pictures())
	}
	if visible != enoughToolPictures {
		t.Fatalf("expected %d visible tool pictures after cap, got %d", enoughToolPictures, visible)
	}
	if got := len(w.toolHistory[len(w.toolHistory)-1].pictures()); got != 1 {
		t.Fatalf("expected latest step picture to remain visible, got %d", got)
	}
}
