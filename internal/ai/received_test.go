package ai

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"folio/internal/mcpclient"
	"folio/internal/tools"
	"folio/internal/vault"
)

// withDictionary sets up a service whose assistant can look up words. Each has a picture.
func withDictionary(t *testing.T, s *Service, pictures map[string][]byte) *atomic.Int32 {
	t.Helper()
	calls := new(atomic.Int32)
	server := mcp.NewServer(&mcp.Implementation{Name: "dictionary", Version: "1"}, nil)
	server.AddTool(&mcp.Tool{Name: "look_up", Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true}, InputSchema: map[string]any{"type": "object"}},
		func(_ context.Context, r *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			calls.Add(1)
			word := strings.Trim(string(r.Params.Arguments), `{}":word`)
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: word + " (noun)"}, &mcp.ImageContent{Data: pictures[word], MIMEType: "image/png"}}}, nil
		})
	web := httptest.NewServer(mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil))
	t.Cleanup(web.Close)
	s.servers = []mcpclient.Server{{Name: "Words", URL: web.URL}}
	return calls
}

// idOf is how the model knows a picture that it gets.
func idOf(t *testing.T, result string) string {
	t.Helper()
	_, id, ok := strings.Cut(result, "(Picture ")
	if !ok || len(id) < 8 || !strings.Contains(result, `"pictures":[{"height":6,"picture":"`+id[:8]+`","width":8}]`) {
		t.Error("no picture in", result)
		return ""
	}
	return id[:8]
}

func contentOf(t *testing.T, store *vault.Store, name string) []byte {
	t.Helper()
	e, ok := at(store, name)
	if !ok {
		t.Fatal("no file", name)
	}
	f, _, err := store.Asset(e.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	data, err := io.ReadAll(f)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func files(store *vault.Store) (list []string) {
	tree, _ := store.Tree()
	for _, e := range tree {
		if e.Kind == vault.KindAsset && !e.Deleted {
			list = append(list, e.Path)
		}
	}
	return list
}

func TestAPictureFromAServer(t *testing.T) {
	arch := pngOf(t, 8, 6)
	step := 0
	var store *vault.Store
	var id string
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		switch step++; step {
		case 1:
			if !in.offers("save_file") {
				t.Error("the chat can't save pictures")
			}
			sendTool(w, "1", "Words__look_up", `{"word":"arch"}`)
		case 2:
			id = idOf(t, in.results()[0])
			if last.Content != "Picture "+id+":" || !slices.Equal(last.Pictures, []string{dataURL("image/png", arch)}) {
				t.Errorf("the model sees %.200v", last)
			}
			if list := files(store); len(list) > 0 {
				t.Error("nobody wanted", list)
			}
			sendCalls(w, []toolCall{
				toolCallOf("2", "save_file", `{"from":"`+id+`","name":"Arch: [stone]"}`),
				toolCallOf("3", "save_file", `{"from":"`+id+`","name":"The same"}`),
				toolCallOf("4", "save_file", `{"from":"00000000","name":"Another"}`),
				toolCallOf("5", "attach_file", `{"id":"Main.md","fileId":"assets/Arch stone.png","embed":true}`),
			})
		default:
			if got := in.results(); !strings.Contains(got[1], `"path":"assets/Arch stone.png"`) || got[2] != got[1] || !strings.Contains(got[3], "not_found") {
				t.Error(got)
			}
			sendChunks(w, "It is there.")
		}
	})
	withDictionary(t, s, map[string][]byte{"arch": arch})
	q := snapshot("run", "one two")
	q.Servers = []string{"Words"}
	_, final := runEvents(t, mux, q)
	if final.Error != "" || len(final.Edits) != 1 || !strings.Contains(final.Edits[0].Replacement, "![Arch stone.png](assets/Arch%20stone.png)") {
		t.Fatalf("%+v", final)
	}
	if list := files(store); !slices.Equal(list, []string{"assets/Arch stone.png"}) || !bytes.Equal(contentOf(t, store, list[0]), arch) {
		t.Error("saved", list)
	}
	if one := final.Activity[1]; one.Kind != ActivityKindWrite || one.Text != "Saved" || one.Path != "assets/Arch stone.png" {
		t.Errorf("%+v", final.Activity)
	}
}

// The owner can ask for a picture that an earlier answer only looked at. No server is open
// then.
func TestSavingAPictureFromAnEarlierMessage(t *testing.T) {
	p, s, store, mux := eyeFixture(t)
	arch := pngOf(t, 8, 6)
	calls := withDictionary(t, s, map[string][]byte{"arch": arch})
	var id string
	p.answer = func(w http.ResponseWriter, in providerInput) {
		results := in.results()
		switch {
		case in.Instruction == "What is an arch?" && len(results) == 0:
			sendTool(w, "open", "open_server", `{"name":"Words"}`)
		case in.Instruction == "What is an arch?" && len(results) == 1:
			sendTool(w, "look", "Words__look_up", `{"word":"arch"}`)
		case in.Instruction == "Keep the picture" && len(results) == 2:
			id = idOf(t, results[1])
			sendTool(w, "save", "save_file", `{"from":"`+id+`","name":"Arch"}`)
		default:
			sendChunks(w, "ok")
		}
	}
	ask(t, mux, "first", "What is an arch?")
	s, mux = restarted(t, s, store)
	s.servers = []mcpclient.Server{{Name: "Words", URL: "http://127.0.0.1:1/mcp"}}
	ask(t, mux, "second", "Keep the picture")
	if calls.Load() != 1 || !bytes.Equal(contentOf(t, store, "assets/Arch.png"), arch) {
		t.Errorf("%d calls, %v", calls.Load(), files(store))
	}
}

// A run that goes on after a restart has the pictures that it got before, and doesn't ask
// the server again.
func TestARestartKeepsThePicturesOfAServer(t *testing.T) {
	arch := pngOf(t, 8, 6)
	var asked atomic.Int32
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch asked.Add(1) {
		case 1:
			sendTool(w, "1", "Words__look_up", `{"word":"arch"}`)
		case 2:
			close(waiting)
			<-r.Context().Done()
		case 3:
			if got := in.Messages[len(in.Messages)-1].Pictures; len(got) != 1 {
				t.Errorf("%d pictures", len(got))
			}
			sendTool(w, "2", "save_file", `{"from":"`+idOf(t, in.results()[0])+`","name":"Arch"}`)
		default:
			sendChunks(w, "Saved.")
		}
	})
	calls := withDictionary(t, s, map[string][]byte{"arch": arch})
	q := snapshot("run", "one two")
	q.Servers = []string{"Words"}
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "run"); final.Reply != "Saved." || calls.Load() != 1 || !bytes.Equal(contentOf(t, store, "assets/Arch.png"), arch) {
		t.Errorf("%d calls, %+v", calls.Load(), final)
	}
}

// A model that can't see gets to know that there is a picture, and can save it.
func TestAPictureForAModelThatCannotSee(t *testing.T) {
	p, s, store, mux := eyeFixture(t)
	withDictionary(t, s, map[string][]byte{"arch": pngOf(t, 8, 6), "gate": pngOf(t, 6, 8)})
	p.answer = func(w http.ResponseWriter, in providerInput) {
		results := in.results()
		switch {
		case slices.ContainsFunc(in.Messages, func(m providerMessage) bool { return len(m.Pictures) > 0 }):
			w.WriteHeader(http.StatusBadRequest)
		case len(results) == 0:
			sendTool(w, "1", "Words__look_up", `{"word":"arch"}`)
		case len(results) == 1:
			sendTool(w, "2", "save_file", `{"from":"`+idOf(t, results[0])+`","name":"Arch"}`)
		case len(results) == 2:
			sendTool(w, "3", "Words__look_up", `{"word":"gate"}`)
		default:
			if !strings.Contains(results[2], "you can't see pictures") {
				t.Error(results[2])
			}
			sendChunks(w, "ok")
		}
	}
	q := inOwnChat("run", "chat", "What is an arch?")
	q.Servers = []string{"Words"}
	if _, final := runEvents(t, mux, q); final.Error != "" {
		t.Fatal(final.Error)
	}
	if list := files(store); !slices.Equal(list, []string{"assets/Arch.png"}) {
		t.Error("saved", list)
	}
}

// theWeb has the same for everybody: a text for each address, and nothing else.
type theWeb struct {
	texts  map[string]string
	loaded []string
}

func (f *theWeb) RoundTrip(r *http.Request) (*http.Response, error) {
	f.loaded = append(f.loaded, r.URL.String())
	res := httptest.NewRecorder()
	if text, ok := f.texts[r.URL.String()]; ok {
		io.WriteString(res, text)
	} else {
		res.WriteHeader(http.StatusNotFound)
	}
	out := res.Result()
	out.Request = r
	return out, nil
}

func onTheWeb(s *Service, texts map[string]string) *theWeb {
	web := &theWeb{texts: texts}
	s.web.Through(web)
	return web
}

// Many servers give only the address of a sound or picture. An instruction from
// before there was download can say that save_file takes it.
func TestSavingAFileFromAnAddress(t *testing.T) {
	const address = "https://words.example/uk/arch.mp3"
	step := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			sendCalls(w, []toolCall{
				toolCallOf("1", "save_file", `{"from":"`+address+`","name":"arch UK"}`),
				toolCallOf("2", "save_file", `{"from":"`+address+`","name":"arch US"}`),
				toolCallOf("3", "save_file", `{"from":"https://words.example/gone.mp3","name":"gone"}`),
				toolCallOf("4", "patch_note", `{"id":"Main.md","edits":[{"expectedText":"one","replacement":"one [UK](<assets/arch UK.mp3>)"}]}`),
			})
		default:
			if got := in.results(); !strings.Contains(got[0], `"path":"assets/arch UK.mp3"`) || got[1] != got[0] || !strings.Contains(got[2], "answered with 404") {
				t.Error(got)
			}
			sendChunks(w, "It is there.")
		}
	})
	withDictionary(t, s, nil)
	onTheWeb(s, map[string]string{address: "ID3 a sound"})
	q := snapshot("run", "one two")
	q.Servers = []string{"Words"}
	_, final := runEvents(t, mux, q)
	if final.Error != "" || len(final.Edits) != 1 {
		t.Fatalf("%+v", final)
	}
	if list := files(store); !slices.Equal(list, []string{"assets/arch UK.mp3"}) || string(contentOf(t, store, list[0])) != "ID3 a sound" {
		t.Error("saved", list)
	}
	if one := final.Activity[0]; one.Kind != ActivityKindWrite || one.Text != "Saved" || one.Path != "assets/arch UK.mp3" {
		t.Errorf("%+v", final.Activity)
	}
}

func TestWhoCanSaveFiles(t *testing.T) {
	s, _, _ := fixture(t, nil)
	w := prepared(t, s, snapshot("run", "one two"))
	if _, ok := w.tool("save_file"); ok {
		t.Error("no server can send one")
	}
	w.servers = []mcpclient.Server{{Name: "Words"}}
	if _, ok := w.tool("save_file"); !ok {
		t.Error("the chat can't")
	}
	w.role = ModelRoleCheap
	if _, ok := w.tool("save_file"); ok {
		t.Error("a helper can")
	}
	w.role, w.target = "", &target{}
	if _, ok := w.tool("save_file"); ok {
		t.Error("a scheduled task can")
	}
}

// Only the newest are there to be saved, so that a server can't fill the memory.
func TestTooManyPicturesFromServers(t *testing.T) {
	w := &work{outside: outside{}}
	w.unseen = cannotSee
	third := receivedBytes / 3
	for _, id := range []string{"a", "b", "c", "a", "d"} {
		w.receive([]received{{ID: id, Data: make([]byte, third)}})
	}
	var left []string
	for _, p := range w.received {
		left = append(left, p.ID)
	}
	if !slices.Equal(left, []string{"c", "a", "d"}) {
		t.Error(left)
	}
}

func TestReceiveDeduplicatesAlreadyShownPictures(t *testing.T) {
	w := &work{}
	p1 := received{ID: "pic-1", Data: samplePNG}
	p2 := received{ID: "pic-2", Data: pngOf(t, 2, 2)}

	// First receive shows p1.
	first := w.receive([]received{p1})
	if len(first) != 1 || first[0].Path != shownAs("pic-1") {
		t.Fatalf("expected pic-1 to be shown, got %+v", first)
	}
	// Simulate the picture being added to toolHistory as a view message.
	w.show(first)

	// Receiving pic-1 again (e.g. lookup + save returning the same image) and
	// duplicate pic-2 in the same batch should only emit pic-2 once.
	second := w.receive([]received{p1, p2, p2})
	if len(second) != 1 || second[0].Path != shownAs("pic-2") {
		t.Fatalf("expected only pic-2 once, got %+v", second)
	}
	// Both remain available for save_file via w.sent.
	if _, ok := w.sent("pic-1"); !ok {
		t.Fatal("expected pic-1 to remain available in w.received")
	}
	if _, ok := w.sent("pic-2"); !ok {
		t.Fatal("expected pic-2 to remain available in w.received")
	}
}

func TestDownloadingSubtitles(t *testing.T) {
	const address, film = "https://films.example/alien.srt", "1\n00:00:01,000 --> 00:00:03,000\nI had to pull some strings\n"
	step := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			if in.offers("save_file") {
				t.Error("no server can send one")
			}
			sendCalls(w, []toolCall{
				toolCallOf("1", "download", `{"url":"`+address+`","path":"Films/Alien.srt"}`),
				toolCallOf("2", "grep", `{"pattern":"pull\\w* .*strings","path":"Films/Alien.srt"}`),
				toolCallOf("3", "download", `{"url":"https://films.example/gone.srt"}`),
				toolCallOf("4", "download", `{"url":"`+address+`","path":"Films/Alien.srt"}`),
			})
		default:
			got := in.results()
			if !strings.Contains(got[0], `"path":"Films/Alien.srt"`) || !strings.Contains(got[1], `3:I had to pull some strings`) || !strings.Contains(got[2], "answered with 404") || !strings.Contains(got[3], `"code":"exists"`) {
				t.Error(got)
			}
			sendChunks(w, "Somebody used their influence.")
		}
	})
	onTheWeb(s, map[string]string{address: film})
	_, final := runEvents(t, mux, snapshot("run", "one two"))
	if final.Error != "" || len(final.Actions) != 0 {
		t.Fatalf("%+v", final)
	}
	if list := files(store); !slices.Equal(list, []string{"Films/Alien.srt"}) || string(contentOf(t, store, list[0])) != film {
		t.Error("saved", list)
	}
	saved, _ := tools.At(store, "Films/Alien.srt")
	want := []Activity{
		{Kind: ActivityKindWrite, Text: "Downloaded", Path: "Films/Alien.srt", Saved: saved.ID},
		{Kind: ActivityKindSearch, Text: "Searched for", Query: `pull\w* .*strings`, Path: "Films/Alien.srt", Note: "1 result"},
		{Kind: ActivityKindWrite, Text: "Downloaded", URL: "https://films.example/gone.srt", Note: "Failed"},
		{Kind: ActivityKindWrite, Text: "Downloaded", URL: address, Note: "Failed"},
	}
	if !reflect.DeepEqual(final.Activity, want) {
		t.Errorf("%+v", final.Activity)
	}
}

func TestARestartDownloadsNothingTwice(t *testing.T) {
	const address = "https://films.example/alien.txt"
	var asked atomic.Int32
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch asked.Add(1) {
		case 1:
			sendTool(w, "1", "download", `{"url":"`+address+`"}`)
		case 2:
			close(waiting)
			<-r.Context().Done()
		case 3:
			sendTool(w, "2", "grep", `{"pattern":"strings","path":"assets/alien.txt"}`)
		default:
			if got := in.results(); !strings.Contains(got[1], "1:Pull some strings") {
				t.Error(got)
			}
			sendChunks(w, "Found.")
		}
	})
	web := onTheWeb(s, map[string]string{address: "Pull some strings"})
	call(t, mux, "POST", "/api/ai/runs", snapshot("run", "one two"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "run"); final.Reply != "Found." || len(web.loaded) != 1 || !slices.Equal(files(store), []string{"assets/alien.txt"}) {
		t.Errorf("%v, %+v", web.loaded, final)
	}
}

// Pages are kept for the chat that opened them, and another chat gets them anew.
func TestAChatOpensAPageOnce(t *testing.T) {
	const address = "https://films.example/idioms"
	step := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch step++; step {
		case 1, 5:
			sendTool(w, "open", "open_url", `{"url":"`+address+`"}`)
		case 3:
			sendTool(w, "look", "grep", `{"pattern":"strings","path":"`+address+`"}`)
		default:
			sendChunks(w, "Done.")
		}
	})
	web := onTheWeb(s, map[string]string{address: "Pull some strings"})
	for i, want := range []int{1, 1, 2} {
		q := snapshot("run"+strconv.Itoa(i), "one two")
		if q.ConversationID = "chat"; i == 2 {
			q.ConversationID = "other"
		}
		if _, final := runEvents(t, mux, q); final.Error != "" || len(web.loaded) != want {
			t.Errorf("%d: %v, %+v", i, web.loaded, final)
		}
	}
}
