package ai

import (
	"encoding/base64"
	"encoding/json/v2"
	"net/http"
	"strings"
	"testing"
	"time"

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
func browse(t *testing.T, s *Service, mux http.Handler, id string, answer func(CanvasCall) CanvasResult) {
	seen := 0
	for start := time.Now(); time.Since(start) < 10*time.Second; time.Sleep(time.Millisecond) {
		s.mu.Lock()
		r := s.runs[id]
		var frames [][]byte
		if r != nil {
			frames = r.frames[seen:]
		}
		done := r != nil && r.done
		s.mu.Unlock()
		for _, frame := range frames {
			seen++
			var e RunEvent
			if json.Unmarshal(frame, &e) == nil && e.Canvas != nil {
				path := "/api/ai/runs/" + id + "/canvas/" + e.Canvas.ID
				call(t, mux, "PUT", path, answer(*e.Canvas), 200)
				call(t, mux, "PUT", path, CanvasResult{}, 404)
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
			sendTool(w, "1", "read_attachment", `{"path":"Plan one.excalidraw"}`)
		case 2:
			if !strings.Contains(in.result(), "read_canvas") {
				t.Error(in.result())
			}
			sendTool(w, "2", "read_canvas", `{"path":"Plan%20one.excalidraw"}`)
		case 3:
			if !strings.Contains(in.result(), `"path":"Plan one.excalidraw"`) || !strings.Contains(in.result(), `"shapes":[{"id":"a","kind":"rect","x":1}]`) || in.pictures() != 1 || !strings.Contains(in.last(), "Plan one.excalidraw as it looks now") {
				t.Error(in.result(), in.last())
			}
			sendTool(w, "3", "edit_canvas", `{"path":"Plan one.excalidraw","change":[{"id":"a","x":20,"color":"red"}]}`)
		case 4:
			if in.pictures() != 1 || !strings.Contains(in.result(), `"problems":["a and b overlap."]`) {
				t.Error("the newest picture alone goes along", in.pictures(), in.result())
			}
			sendTool(w, "4", "edit_canvas", `{"path":"/Plan one.excalidraw","remove":["gone"]}`)
		case 5:
			if !strings.Contains(in.result(), "There is no shape") {
				t.Error(in.result())
			}
			sendTool(w, "5", "edit_canvas", `{"name":"Trip","add":[{"id":"cat","kind":"image","x":0,"y":0,"image":"/assets/cat.png"}]}`)
		case 6:
			if in.pictures() != 2 || !strings.Contains(in.result(), `"embed":"![Trip](assets/Trip.excalidraw)"`) {
				t.Error(in.pictures(), in.result())
			}
			sendTool(w, "6", "edit_canvas", `{"path":"assets/Trip.excalidraw","change":[{"id":"cat","width":50}]}`)
		case 7:
			sendTool(w, "7", "edit_canvas", `{"name":"trip","change":[{"id":"cat","width":50}]}`)
		case 8:
			if !strings.Contains(in.result(), "already made") {
				t.Error(in.result())
			}
			sendTool(w, "8", "apply_edits", `{"reply":"Drawn","edits":[{"regionId":"part-1","expected":"one\n","replacement":"one\n\n![Trip](assets/Trip.excalidraw)"}]}`)
		}
	})
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	var calls []CanvasCall
	browse(t, s, mux, q.ID, func(c CanvasCall) CanvasResult {
		calls = append(calls, c)
		x := 1.0
		result := CanvasResult{Shapes: []Shape{{ID: "a", Kind: ShapeKindRect, X: &x}}, Picture: samplePNG}
		switch len(calls) {
		case 2:
			result.Problems = []string{"a and b overlap."}
		case 3:
			return CanvasResult{Error: `There is no shape with the ID "gone".`}
		}
		if c.Entry == nil {
			result.Path = "assets/" + c.Name + ".excalidraw"
		}
		return result
	})
	if len(calls) != 5 || !calls[0].All || calls[0].Entry.ID != "asset-a" || calls[1].All || len(calls[2].Edits) != 2 || calls[3].Name != "Trip" || calls[3].Edits[0].Add[0].Image != "assets/cat.png" || len(calls[4].Edits) != 2 || calls[4].Entry != nil {
		t.Fatalf("%+v", calls)
	}
	_, done := runEvents(t, mux, q)
	if done.Error != "" || len(done.Edits) != 1 || len(done.Actions) != 2 {
		t.Fatalf("%+v", done)
	}
	// What the browser refused is not part of it.
	if a := done.Actions[0]; a.Kind != ChangeKindEditCanvas || a.Entry.ID != "asset-a" || len(a.Canvas) != 1 || a.Canvas[0].Change[0].Color != ShapeColorRed {
		t.Errorf("%+v", a)
	}
	if a := done.Actions[1]; a.Kind != ChangeKindCreateCanvas || a.Path != "assets/Trip.excalidraw" || len(a.Canvas) != 2 {
		t.Errorf("%+v", a)
	}
}

func TestCanvasesInAComment(t *testing.T) {
	turn := 0
	s, store, mux, q := canvasFixture(t, "![](<Plan one.excalidraw>)\n\n![](assets/Other.excalidraw)", func(w http.ResponseWriter, in canvasInput) {
		turn++
		switch turn {
		case 1:
			sendTool(w, "1", "edit_canvas", `{"path":"assets/Other.excalidraw","remove":["a"]}`)
		case 2:
			if !strings.Contains(in.result(), "canvas of its passage") {
				t.Error(in.result())
			}
			sendTool(w, "2", "edit_canvas", `{"path":"Plan one.excalidraw","remove":["a"]}`)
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
	browse(t, s, mux, q.ID, func(CanvasCall) CanvasResult { return CanvasResult{} })
	if _, done := runEvents(t, mux, q); done.Reply != "Removed." || len(done.Actions) != 1 || done.Actions[0].Entry.ID != "asset-a" {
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
			sendTool(w, "1", "read_canvas", `{"path":"assets/Other.excalidraw"}`)
		case len(in.Messages) == 4:
			sendTool(w, "2", "read_canvas", `{"path":"assets/Other.excalidraw"}`)
		default:
			sendChunks(w, "Empty.")
		}
	})
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	browse(t, s, mux, q.ID, func(CanvasCall) CanvasResult { return CanvasResult{Picture: samplePNG} })
	if _, done := runEvents(t, mux, q); !refused || done.Reply != "Empty." || done.Error != "" || len(done.Actions) != 0 {
		t.Errorf("%+v", done)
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
	if _, done := runEvents(t, mux, q); !strings.Contains(done.Reply, "in time") || len(done.Actions) != 0 {
		t.Errorf("%+v", done)
	}
	call(t, mux, "PUT", "/api/ai/runs/other/canvas/x", CanvasResult{}, 404)
}

func TestShapesThatNoCanvasCanHave(t *testing.T) {
	for _, args := range []string{
		`{}`,
		`{"name":"a","path":"b","remove":["a"]}`,
		`{"name":"a"}`,
		`{"name":"a/b","remove":["a"]}`,
		`{"name":"a","add":[{"kind":"rect"}]}`,
		`{"name":"a","add":[{"id":"a","kind":"star"}]}`,
		`{"name":"a","add":[{"id":"a","color":"pink"}]}`,
		`{"name":"a","add":[{"id":"a","x":1e9}]}`,
		`{"name":"a","add":[{"id":"a","width":-1}]}`,
		`{"name":"a","add":[{"id":"a","textSize":2}]}`,
		`{"name":"a","add":[{"id":"a","points":[[1]]}]}`,
		`{"name":"a","add":[{"id":"a","glow":true}]}`,
		`{"name":"a","add":[{"id":"a","image":"gone.png"}]}`,
		`{"path":"gone.excalidraw","remove":["a"]}`,
	} {
		_, store, _ := fixture(t, nil)
		w := &work{docs: store}
		if _, err := w.editCanvas(t.Context(), args); err == nil {
			t.Error(args)
		} else if !correctable(err) {
			t.Error(args, err)
		}
	}
}
