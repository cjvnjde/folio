package ai

import (
	"encoding/base64"
	"encoding/json/v2"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
)

var samplePNG, _ = base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

// canvasInput reads messages that can also hold pictures.
type canvasInput struct {
	Messages []struct {
		Role    string `json:"role"`
		Content any    `json:"content"`
	} `json:"messages"`
}

func (in canvasInput) last() string {
	data, _ := json.Marshal(in.Messages[len(in.Messages)-1].Content)
	return string(data)
}

func (in canvasInput) pictures() int {
	data, _ := json.Marshal(in.Messages)
	return strings.Count(string(data), "data:image/png")
}

// result is what the last call returned. A picture can follow it.
func (in canvasInput) result() string {
	for i := len(in.Messages) - 1; i >= 0; i-- {
		if text, ok := in.Messages[i].Content.(string); ok && in.Messages[i].Role == "tool" {
			return text
		}
	}
	return ""
}

func canvasFixture(t *testing.T, note string, upstream func(http.ResponseWriter, canvasInput)) (*Service, *vault.Store, http.Handler, RunRequest) {
	t.Helper()
	s, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var in canvasInput
		if err := json.UnmarshalRead(r.Body, &in); err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(in.Messages) > 0 && in.Messages[0].Content == titlePolicy {
			sendChunks(w, "Title")
			return
		}
		upstream(w, in)
	})
	for i, name := range []string{"Plan one.excalidraw", "assets/Other.excalidraw", "assets/cat.png"} {
		data := []byte(`{"type":"excalidraw","elements":[]}`)
		if strings.HasSuffix(name, ".png") {
			data = samplePNG
		}
		addAsset(t, store, "asset-"+string(rune('a'+i)), name, data)
	}
	q := snapshot("run", note)
	if _, err := store.Apply(vault.Operation{Kind: "edit", EntityID: "main", OpID: "note", DeviceID: "test", DeviceSequence: 4, BaseRevision: 1, BaseText: new("one two"), Text: note}); err != nil {
		t.Fatal(err)
	}
	q.BaseRevision = 2
	return s, store, mux, q
}

// browse answers the calls of a run like the browser.
func browse(t *testing.T, s *Service, mux http.Handler, id string, answer func(tools.CanvasCall) tools.CanvasResult) {
	t.Helper()
	seen := 0
	for start := time.Now(); time.Since(start) < 10*time.Second; time.Sleep(time.Millisecond) {
		s.mu.Lock()
		r := s.runs[id]
		var frames []frame
		if r != nil {
			frames = r.frames[seen:]
		}
		done := r != nil && r.done
		s.mu.Unlock()
		for _, f := range frames {
			seen++
			var e RunEvent
			if json.Unmarshal(f.data, &e) == nil && e.Canvas != nil {
				path := "/api/ai/runs/" + id + "/canvas/" + e.Canvas.ID
				call(t, mux, "PUT", path, answer(*e.Canvas), 200)
				call(t, mux, "PUT", path, tools.CanvasResult{}, 404)
			}
		}
		if done {
			return
		}
	}
	t.Error("the run did not end")
}

func TestCanvasesInAChat(t *testing.T) {
	turn := 0
	s, _, mux, q := canvasFixture(t, "one\n\n![Plan](Plan%20one.excalidraw)", func(w http.ResponseWriter, in canvasInput) {
		turn++
		switch turn {
		case 1:
			if text, _ := in.Messages[1].Content.(string); !strings.Contains(text, `"canvases":["Plan one.excalidraw"]`) {
				t.Error(text)
			}
			sendTool(w, "1", "read_asset", `{"id":"Plan one.excalidraw"}`)
		case 2:
			if !strings.Contains(in.result(), "read_canvas") {
				t.Error(in.result())
			}
			sendTool(w, "2", "read_canvas", `{"id":"Plan one.excalidraw"}`)
		case 3:
			if !strings.Contains(in.result(), `"path":"Plan one.excalidraw"`) || !strings.Contains(in.result(), `"shapes":[{"id":"a","kind":"rect","x":1}]`) || in.pictures() != 1 || !strings.Contains(in.last(), "Plan one.excalidraw:") {
				t.Error(in.result(), in.last())
			}
			sendTool(w, "3", "edit_canvas", `{"id":"Plan one.excalidraw","change":[{"id":"a","x":20,"color":"red"}]}`)
		case 4:
			if in.pictures() != 1 || !strings.Contains(in.result(), `"problems":["a and b overlap."]`) {
				t.Error("the newest picture alone goes along", in.pictures(), in.result())
			}
			sendTool(w, "4", "edit_canvas", `{"id":"asset-a","remove":["gone"]}`)
		case 5:
			if !strings.Contains(in.result(), "There is no shape") {
				t.Error(in.result())
			}
			sendTool(w, "5", "edit_canvas", `{"name":"Trip","add":[{"id":"cat","kind":"image","x":0,"y":0,"image":"assets/cat.png"}]}`)
		case 6:
			if in.pictures() != 2 || !strings.Contains(in.result(), `"embed":"![Trip](assets/Trip.excalidraw)"`) {
				t.Error(in.pictures(), in.result())
			}
			sendTool(w, "6", "edit_canvas", `{"id":"assets/Trip.excalidraw","change":[{"id":"cat","width":50}]}`)
		case 7:
			sendTool(w, "7", "edit_canvas", `{"name":"trip","change":[{"id":"cat","width":50}]}`)
		case 8:
			if !strings.Contains(in.result(), "already a canvas") {
				t.Error(in.result())
			}
			sendTool(w, "8", "duplicate_file", `{"sourceId":"assets/Trip.excalidraw","path":"Copy.excalidraw"}`)
		case 9:
			sendTool(w, "9", "edit_canvas", `{"id":"Copy.excalidraw","remove":["cat"]}`)
		case 10:
			sendTool(w, "10", "patch_note", `{"id":"Main.md","finalReply":"Drawn","edits":[{"expectedText":"one\n","replacement":"one\n\n![Trip](assets/Trip.excalidraw)"}]}`)
		}
	})
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	var calls []tools.CanvasCall
	browse(t, s, mux, q.ID, func(c tools.CanvasCall) tools.CanvasResult {
		calls = append(calls, c)
		result := tools.CanvasResult{Shapes: []tools.Shape{{ID: "a", Kind: tools.ShapeKindRect, X: new(1.0)}}, Picture: samplePNG}
		switch len(calls) {
		case 2:
			result.Problems = []string{"a and b overlap."}
		case 3:
			return tools.CanvasResult{Error: `There is no shape with the ID "gone".`}
		}
		return result
	})
	if len(calls) != 6 || !calls[0].All || calls[0].Entry.ID != "asset-a" || calls[1].All || len(calls[2].Edits) != 2 || calls[3].Entry != nil || calls[3].Edits[0].Add[0].Image != "assets/cat.png" || len(calls[4].Edits) != 2 || calls[4].Entry != nil || len(calls[5].Edits) != 3 {
		t.Fatalf("%+v", calls)
	}
	_, done := runEvents(t, mux, q)
	if done.Error != "" || done.Reply != "Drawn" || len(done.Edits) != 1 || len(done.Actions) != 3 {
		t.Fatalf("%+v", done)
	}
	// What the browser refused is not part of it.
	for i, want := range []struct {
		kind  ChangeKind
		path  string
		edits int
	}{{ChangeKindCreateCanvas, "assets/Trip.excalidraw", 2}, {ChangeKindCreateCanvas, "Copy.excalidraw", 3}, {ChangeKindEditCanvas, "Plan one.excalidraw", 1}} {
		if a := done.Actions[i]; a.Kind != want.kind || a.Path != want.path || len(a.Canvas) != want.edits || (a.Entry != nil) != (want.kind == ChangeKindEditCanvas) {
			t.Errorf("%+v", a)
		}
	}
	if a := done.Actions[2]; a.Entry.ID != "asset-a" || a.Canvas[0].Change[0].Color != tools.ShapeColorRed {
		t.Errorf("%+v", a)
	}
}

func TestCanvasesInAComment(t *testing.T) {
	turn := 0
	s, store, mux, q := canvasFixture(t, "![](<Plan one.excalidraw>)\n\n![](assets/Other.excalidraw)", func(w http.ResponseWriter, in canvasInput) {
		turn++
		switch turn {
		case 1:
			sendTool(w, "1", "edit_canvas", `{"id":"Plan one.excalidraw","remove":["a"]}`)
		case 2:
			sendTool(w, "2", "edit_canvas", `{"id":"assets/Other.excalidraw","remove":["a"]}`)
		default:
			sendChunks(w, "Removed.")
		}
	})
	const quote = "![](<Plan one.excalidraw>)"
	q.ThreadID, q.Selection, q.Prompt = "thread", &Selection{From: 0, To: len(quote), Quote: quote}, "Remove a"
	thread := vault.Thread{ID: "thread", DocumentID: "main", From: 0, To: len(quote), Quote: quote, Status: "open", Messages: []vault.Message{{ID: "1", Author: "user", Text: q.Prompt}}}
	if _, err := store.Apply(vault.Operation{OpID: "comment", DeviceID: "test", DeviceSequence: 5, EntityID: "main", Kind: "thread", BaseRevision: 2, Thread: &thread}); err != nil {
		t.Fatal(err)
	}
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	browse(t, s, mux, q.ID, func(tools.CanvasCall) tools.CanvasResult { return tools.CanvasResult{} })
	if _, done := runEvents(t, mux, q); done.Reply != "Removed." || len(done.Actions) != 2 || done.Actions[0].Entry.ID != "asset-a" || done.Actions[1].Path != "assets/Other.excalidraw" {
		t.Errorf("%+v", done)
	}
}

func TestAModelThatTakesNoPictures(t *testing.T) {
	refused := false
	s, _, mux, q := canvasFixture(t, "one", func(w http.ResponseWriter, in canvasInput) {
		switch {
		case in.pictures() > 0:
			refused = true
			w.WriteHeader(404)
		case len(in.Messages) == 2:
			sendTool(w, "1", "read_canvas", `{"id":"assets/Other.excalidraw"}`)
		case len(in.Messages) == 5:
			sendTool(w, "2", "read_canvas", `{"id":"assets/Other.excalidraw"}`)
		default:
			sendChunks(w, "Empty.")
		}
	})
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	looks := 0
	browse(t, s, mux, q.ID, func(tools.CanvasCall) tools.CanvasResult {
		looks++
		return tools.CanvasResult{Picture: samplePNG}
	})
	if _, done := runEvents(t, mux, q); !refused || looks != 2 || done.Reply != "Empty." || done.Error != "" || len(done.Actions) != 0 {
		t.Errorf("%d %+v", looks, done)
	}
}

func TestABrowserThatDoesNotAnswer(t *testing.T) {
	s, _, mux, q := canvasFixture(t, "one", func(w http.ResponseWriter, in canvasInput) {
		if len(in.Messages) == 2 {
			sendTool(w, "1", "edit_canvas", `{"name":"Plan","add":[{"id":"a","kind":"rect","x":0,"y":0}]}`)
			return
		}
		sendChunks(w, in.result())
	})
	s.answerTimeout = time.Millisecond
	q.Prompt = "Draw a plan"
	if _, done := runEvents(t, mux, q); !strings.Contains(done.Reply, "in time") || len(done.Actions) != 0 {
		t.Errorf("%+v", done)
	}
	call(t, mux, "PUT", "/api/ai/runs/other/canvas/x", tools.CanvasResult{}, 404)
}

// A canvas that no browser drew is not asked for again after a restart.
func TestARestartAfterABrowserThatDidNotAnswer(t *testing.T) {
	var step atomic.Int32
	waiting := make(chan struct{})
	s, store, mux, q := canvasFixture(t, "one", func(w http.ResponseWriter, in canvasInput) {
		switch step.Add(1) {
		case 1:
			sendTool(w, "1", "edit_canvas", `{"name":"New","add":[{"id":"a","kind":"rect"}]}`)
		case 2:
			close(waiting)
			time.Sleep(300 * time.Millisecond)
		default:
			sendChunks(w, "Without it.")
		}
	})
	q.Prompt = "Draw a canvas"
	s.answerTimeout = 50 * time.Millisecond
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	<-waiting
	next, fresh := restarted(t, s, store)
	next.answerTimeout = time.Minute
	if final := followed(t, fresh, q.ID); final.Reply != "Without it." {
		t.Errorf("%+v", final)
	}
}
