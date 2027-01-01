package ai

import (
	"bytes"
	"encoding/base64"
	"encoding/json/v2"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/vault"
)

func pngOf(t *testing.T, width, height int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// studioFixture has a chat model that chat plays, and an image model that paints.
func studioFixture(t *testing.T, chat func(http.ResponseWriter, *http.Request, providerInput), paint func(prompt string, source []byte) []byte) (*Service, *vault.Store, http.Handler) {
	t.Helper()
	return providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var prompt string
		var source []byte
		switch r.URL.Path {
		case "/v1/chat/completions":
			var in providerInput
			if err := json.UnmarshalRead(r.Body, &in); err != nil || in.Messages[0].Content != titlePolicy && !in.latest() {
				t.Error("malformed chat request", err)
			}
			w.Header().Set("Content-Type", "text/event-stream")
			if in.Messages[0].Content == titlePolicy {
				sendChunks(w, "Title")
				return
			}
			chat(w, r, in)
			return
		case "/v1/images/generations":
			var q ImageRequest
			if err := json.UnmarshalRead(r.Body, &q); err != nil || q.Model != "illustrator" {
				t.Error("unexpected image request", q, err)
			}
			prompt = q.Prompt
		case "/v1/images/edits":
			prompt = r.FormValue("prompt")
			file, _, err := r.FormFile("image")
			if err != nil {
				t.Error(err)
				return
			}
			source, _ = io.ReadAll(file)
		default:
			t.Error("unexpected request", r.URL.Path)
		}
		data := paint(prompt, source)
		if data == nil {
			w.WriteHeader(400)
			io.WriteString(w, `{"error":{"message":"not allowed"}}`)
			return
		}
		fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, base64.StdEncoding.EncodeToString(data))
	})
}

// results are what the tools returned so far.
func (in providerInput) results() []string {
	var list []string
	for _, m := range in.Messages {
		if m.Role == "tool" {
			list = append(list, m.Content)
		}
	}
	return list
}

func at(store *vault.Store, name string) (vault.Entry, bool) {
	tree, _ := store.Tree()
	for _, e := range tree {
		if e.Path == name && !e.Deleted {
			return e, true
		}
	}
	return vault.Entry{}, false
}

func TestAPictureFromTheChat(t *testing.T) {
	fox, dark := pngOf(t, 8, 6), pngOf(t, 9, 6)
	step := 0
	var store *vault.Store
	_, store, mux := studioFixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			if !in.offers("make_picture") {
				t.Error("the chat can't make pictures")
			}
			sendTool(w, "1", "make_picture", `{"prompt":"A fox in the snow, watercolor","name":"Fox: in [the] snow/"}`)
		case 2:
			// The file is there while the assistant goes on.
			e, ok := at(store, "assets/Fox in the snow.png")
			if got := in.results(); !ok || len(got) != 1 || !strings.Contains(got[0], e.ID) || !strings.Contains(got[0], e.Path) {
				t.Errorf("%v %v", ok, got)
			}
			sendTool(w, "2", "make_picture", `{"prompt":"Make it night","name":"Fox in the snow","source":"assets/Fox in the snow.png"}`)
		case 3:
			sendTool(w, "3", "attach_file", `{"id":"Main.md","fileId":"assets/Fox in the snow (2).png","embed":true}`)
		default:
			sendChunks(w, "Here it is.")
		}
	}, func(prompt string, source []byte) []byte {
		if prompt == "Make it night" {
			if !bytes.Equal(source, fox) {
				t.Error("changed another picture")
			}
			return dark
		}
		if prompt != "A fox in the snow, watercolor" || source != nil {
			t.Errorf("painted %q", prompt)
		}
		return fox
	})
	_, final := runEvents(t, mux, snapshot("q1", "one two"))
	first, _ := at(store, "assets/Fox in the snow.png")
	second, _ := at(store, "assets/Fox in the snow (2).png")
	want := []Activity{
		{Kind: ActivityKindPicture, Text: "Made", Path: first.Path, Picture: &Picture{first.ID, 8, 6}},
		{Kind: ActivityKindPicture, Text: "Made", Path: second.Path, Picture: &Picture{second.ID, 9, 6}},
	}
	if final.Reply != "Here it is." || len(final.Activity) != 3 || !reflect.DeepEqual(final.Activity[:2], want) || first.ID == "" || second.ID == "" {
		t.Fatalf("%+v", final)
	}
	if len(final.Edits) != 1 || !strings.Contains(final.Edits[0].Replacement, "![Fox in the snow (2).png](assets/Fox%20in%20the%20snow%20%282%29.png)") {
		t.Fatalf("%+v", final.Edits)
	}
	var chats []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats); err != nil {
		t.Fatal(err)
	}
	if got := chats[0].Messages[1].Activity[:2]; !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
}

func TestPicturesThatCannotBeMade(t *testing.T) {
	step := 0
	_, store, mux := studioFixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if step++; step > 1 {
			for i, want := range []string{"not_found", "unsupported", "HTTP 400", "assets/One.png", `"code":"limit"`} {
				if got := in.results()[i]; !strings.Contains(got, want) {
					t.Errorf("result %d: %s", i+1, got)
				}
			}
			sendChunks(w, "Sorry.")
			return
		}
		sendCalls(w, []toolCall{
			toolCallOf("1", "make_picture", `{"prompt":"Darker","name":"Fox","source":"nothing.png"}`),
			toolCallOf("2", "make_picture", `{"prompt":"Darker","name":"Fox","source":"Extra.md"}`),
			toolCallOf("3", "make_picture", `{"prompt":"Something bad","name":"Bad"}`),
			toolCallOf("4", "make_picture", `{"prompt":"One","name":"One"}`),
			toolCallOf("5", "make_picture", `{"prompt":"Two","name":"Two"}`),
		})
	}, func(prompt string, _ []byte) []byte {
		if prompt == "Something bad" {
			return nil
		}
		return pngOf(t, 4, 4)
	})
	_, final := runEvents(t, mux, snapshot("q1", "one two"))
	if _, more := at(store, "assets/Two.png"); more || final.Reply != "Sorry." || len(final.Activity) != 1 || final.Activity[0].Path != "assets/One.png" {
		t.Fatalf("%+v", final)
	}
}

func TestWhoCanMakePictures(t *testing.T) {
	s, _, _ := studioFixture(t, nil, nil)
	q := snapshot("q1", "one two")
	w := prepared(t, s, q)
	if _, ok := w.tool("make_picture"); ok {
		t.Error("there is no image model")
	}
	w.studio = s.studio()
	if _, ok := w.tool("make_picture"); !ok {
		t.Error("the chat can't")
	}
	w.target = &target{}
	if _, ok := w.tool("make_picture"); ok {
		t.Error("a scheduled task can")
	}
	w.target, w.ThreadID = nil, "comment"
	if _, ok := w.tool("make_picture"); !ok {
		t.Error("a comment can't")
	}
	w.about = &subject{}
	if _, ok := w.tool("make_picture"); ok {
		t.Error("a comment on a picture has edit_image")
	}
}

// A comment keeps only text, so its answer shows the picture.
func TestAPictureInAComment(t *testing.T) {
	step := 0
	_, store, mux := studioFixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if step++; step == 1 {
			sendTool(w, "1", "make_picture", `{"prompt":"A fox","name":"Red fox"}`)
			return
		}
		sendChunks(w, "Here it is.")
	}, func(string, []byte) []byte { return pngOf(t, 4, 4) })
	comment(t, store, vault.Thread{ID: "talk", From: 4, To: 7, Quote: "two", Messages: []vault.Message{{ID: "m", Author: "user", Text: "Draw a fox"}}})
	q := snapshot("fox", "one two")
	q.Prompt, q.ThreadID, q.Selection, q.BaseRevision = "Draw a fox", "talk", &Selection{From: 4, To: 7, Quote: "two"}, 2
	if _, final := runEvents(t, mux, q); final.Reply != "Here it is.\n\n![Red fox](assets/Red%20fox.png)" {
		t.Errorf("%q %+v", final.Reply, final)
	}
}

func TestALargePhotoIsMadeSmaller(t *testing.T) {
	var got image.Config
	s, store, _ := studioFixture(t, nil, func(_ string, source []byte) []byte {
		var err error
		if got, _, err = image.DecodeConfig(bytes.NewReader(source)); err != nil {
			t.Error(err)
		}
		return pngOf(t, 4, 4)
	})
	addAsset(t, store, "photo", "Trips/photo.png", pngOf(t, 5000, 2500))
	w := prepared(t, s, snapshot("q1", "one two"))
	w.studio = s.studio()
	if said := use(t, w, "make_picture", `{"prompt":"Remove the sign","name":"","source":"photo"}`); !strings.Contains(said, `"path":"assets/Picture.png"`) || got.Width != 1600 || got.Height != 800 {
		t.Errorf("%s %+v", said, got)
	}
}

// A picture costs money, so a run that starts again keeps the one that it has.
func TestARestartPaintsNothingTwice(t *testing.T) {
	step, painted := 0, 0
	waiting := make(chan struct{})
	s, store, mux := studioFixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			sendTool(w, "1", "make_picture", `{"prompt":"A fox","name":"Fox"}`)
		case 2:
			close(waiting)
			<-r.Context().Done()
		default:
			sendChunks(w, "Here it is.")
		}
	}, func(string, []byte) []byte {
		painted++
		return pngOf(t, 4, 4)
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("q1", "one two"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	final := followed(t, fresh, "q1")
	e, _ := at(store, "assets/Fox.png")
	if painted != 1 || final.Reply != "Here it is." || len(final.Activity) != 1 || final.Activity[0].Picture.ID != e.ID {
		t.Fatalf("painted %d times: %+v", painted, final)
	}
}

// into asks for a picture in a list of Main.md, which has "one two".
func into(id string) RunRequest {
	q := snapshot(id, "- one two")
	q.Prompt = "A misty alpine lake at sunrise with a red canoe tied to a wooden dock"
	q.NewPicture = &NewPicture{Format: "Make it a square picture.", From: 9, To: 9, Before: "\n  "}
	return q
}

const lake = "![A misty alpine lake at sunrise with a red canoe tied to a](assets/A%20misty%20alpine%20lake%20at%20sunrise%20with%20a%20red%20canoe%20tied%20to%20a.png)"

func TestAPictureForThePageComesWithoutABrowser(t *testing.T) {
	s, store, mux := studioFixture(t, nil, func(prompt string, source []byte) []byte {
		if source != nil || prompt != into("").Prompt+"\n\nMake it a square picture." {
			t.Errorf("%q", prompt)
		}
		return pngOf(t, 4, 4)
	})
	s.takeTimeout = time.Millisecond
	s.config.Model = "" // It needs no chat model.
	_, final := runEvents(t, mux, into("lake"))
	if final.Reply != lake || len(final.Edits) != 1 || final.Edits[0].From != 9 || final.Edits[0].Replacement != "\n  "+lake {
		t.Fatalf("%+v", final)
	}
	eventually(t, "it did not come into the note", func() bool { return read(t, store, "Main.md").Text == "one two\n  "+lake })
	for _, path := range []string{"/api/files/main/chat", "/api/ai/runs"} {
		if got := string(call(t, mux, "GET", path, nil, 200)); got != "[]" {
			t.Errorf("%s: %s", path, got)
		}
	}
	// The browser that shows the note does it itself.
	s.takeTimeout = time.Minute
	runEvents(t, mux, into("open"))
	var saved ChangesSaved
	decode(t, call(t, mux, "POST", "/api/ai/runs/open/changes", ChangesClaim{By: "a"}, 200), &saved)
	if !saved.Taken {
		t.Fatal(saved)
	}
	call(t, mux, "PUT", "/api/ai/runs/open/outcome", EditOutcome{OutcomeApplied}, 200)

	for _, change := range []func(*RunRequest){
		func(q *RunRequest) { q.NewPicture.From = 10 },
		func(q *RunRequest) { q.NewPicture.To = 99 },
		func(q *RunRequest) { q.NewPicture.After = strings.Repeat("x", maxAround) },
		func(q *RunRequest) { q.ConversationID = "chat" },
		func(q *RunRequest) { q.DocumentID, q.Text, q.BaseRevision = "", "", 0 },
	} {
		q := into("invalid")
		change(&q)
		call(t, mux, "POST", "/api/ai/runs", q, 400)
	}
	s.config.ImageModel = ""
	call(t, mux, "POST", "/api/ai/runs", into("without"), 400)
}

func TestAPictureForThePageThatFails(t *testing.T) {
	allowed := false
	_, store, mux := studioFixture(t, nil, func(string, []byte) []byte {
		if !allowed {
			return nil
		}
		return pngOf(t, 4, 4)
	})
	if _, final := runEvents(t, mux, into("lake")); !strings.HasPrefix(final.Error, "AI endpoint returned HTTP 400") || len(final.Edits) > 0 {
		t.Fatalf("%+v", final)
	}
	// The owner reads about it when they come back.
	var runs []RunInfo
	decode(t, call(t, mux, "GET", "/api/ai/runs", nil, 200), &runs)
	if len(runs) != 1 || !runs[0].NewPicture || runs[0].Error == "" || runs[0].DocumentID != "main" || runs[0].ConversationID != "" {
		t.Fatalf("%+v", runs)
	}
	var chats ChatList
	if decode(t, call(t, mux, "GET", "/api/ai/chats", nil, 200), &chats); len(chats.Chats) != 0 {
		t.Errorf("%+v", chats)
	}
	allowed = true
	call(t, mux, "DELETE", "/api/ai/runs/lake", nil, 204)
	if got := string(call(t, mux, "GET", "/api/ai/runs", nil, 200)); got != "[]" || read(t, store, "Main.md").Text != "one two" {
		t.Error(got)
	}
}

func TestARestartPaintsNothingTwiceForThePage(t *testing.T) {
	painted := 0
	s, store, mux := studioFixture(t, nil, func(string, []byte) []byte {
		painted++
		return pngOf(t, 4, 4)
	})
	s.takeTimeout = time.Minute
	runEvents(t, mux, into("lake"))
	// As if the server had stopped right after the picture was there.
	q, _ := json.Marshal(into("again"))
	made, _ := at(store, "assets/A misty alpine lake at sunrise with a red canoe tied to a.png")
	step, _ := json.Marshal(logged{
		Answer: completion{ToolCalls: []toolCall{toolCallOf("picture", "make_picture", `{"prompt":"A lake","name":"Lake"}`)}},
		Calls:  []result{{Content: fmt.Sprintf(`{"id":%q,"path":%q}`, made.ID, made.Path)}},
	})
	if _, err := s.db.Exec(`INSERT INTO ai_runs(request_id,request,started) VALUES ('again',?,1); INSERT INTO ai_steps(request_id,number,step) VALUES ('again',1,?)`, string(q), string(step)); err != nil {
		t.Fatal(err)
	}
	_, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "again"); painted != 1 || final.Reply != lake {
		t.Fatalf("painted %d times: %+v", painted, final)
	}
}

// The first picture of a step is there when the server stops during the second.
func TestARestartInTheMiddleOfAStepPaintsNothingTwice(t *testing.T) {
	var first, second atomic.Int32
	waiting := make(chan struct{})
	s, store, mux := studioFixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.results()) == 0 {
			sendCalls(w, []toolCall{toolCallOf("a", "make_picture", `{"prompt":"A","name":"A"}`), toolCallOf("b", "make_picture", `{"prompt":"B","name":"B"}`)})
			return
		}
		sendChunks(w, "Done.")
	}, func(prompt string, _ []byte) []byte {
		if prompt == "A" {
			first.Add(1)
		} else if second.Add(1) == 1 {
			close(waiting)
			time.Sleep(300 * time.Millisecond)
		}
		return pngOf(t, 8, 6)
	})
	call(t, mux, "POST", "/api/ai/runs", snapshot("half", "one two"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "half"); first.Load() != 1 || final.Reply != "Done." {
		t.Errorf("painted %d times: %+v", first.Load(), final)
	}
}

// What did not work stays so, or the rest of the run would not fit any more.
func TestARestartDoesNotTryAFailedPictureAgain(t *testing.T) {
	var asked, painted atomic.Int32
	waiting := make(chan struct{})
	s, store, mux := studioFixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch asked.Add(1) {
		case 1:
			sendTool(w, "1", "edit_image", `{"prompt":"Add a hat"}`)
		case 2:
			close(waiting)
			<-r.Context().Done()
		default:
			sendChunks(w, "It did not work.")
		}
	}, func(string, []byte) []byte {
		if painted.Add(1) == 1 {
			return nil
		}
		return pngOf(t, 9, 6)
	})
	call(t, mux, "POST", "/api/ai/runs", onCat(t, store, "Add a hat"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "about-cat"); painted.Load() != 1 || final.Reply != "It did not work." {
		t.Errorf("painted %d times: %+v", painted.Load(), final)
	}
}
