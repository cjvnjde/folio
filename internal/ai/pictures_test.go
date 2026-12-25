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
	"testing"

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
	if _, ok := w.tool("make_picture"); ok {
		t.Error("a comment can")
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
