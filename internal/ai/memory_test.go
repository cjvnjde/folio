package ai

import (
	"encoding/json/v2"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

func personalOf(t *testing.T, mux http.Handler) Personal {
	t.Helper()
	var p Personal
	if err := json.Unmarshal(call(t, mux, "GET", "/api/ai/personal", nil, 200), &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func linesOf(p Personal) []string {
	list := []string{}
	for _, m := range p.Memories {
		list = append(list, m.Text)
	}
	return list
}

func TestTheAssistantRemembersTheOwner(t *testing.T) {
	step := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		system := in.Messages[0].Content
		if !strings.Contains(system, "Use metric units.") || !in.offers("remember") {
			t.Error("the instructions of the owner or the tools are missing")
		}
		switch step++; step {
		case 1:
			if want := []known{{ID: "dog", Text: "Has a dog"}, {ID: "car", Text: "Has a car"}}; !reflect.DeepEqual(in.Memory, want) {
				t.Errorf("memory %v", in.Memory)
			}
			sendCalls(w, []toolCall{
				toolCallOf("1", "remember", `{"text":"Likes  slow films\n"}`),
				toolCallOf("2", "remember", `{"text":"Likes tea"}`),
				toolCallOf("3", "remember", `{"text":"Has a dog called Bo","id":"dog"}`),
				toolCallOf("4", "remember", `{"text":"Has a car"}`),
				toolCallOf("5", "remember", `{"id":"car"}`),
				toolCallOf("6", "remember", `{"id":"q1-2"}`),
				toolCallOf("7", "remember", `{"id":"nothing"}`),
			})
		case 2:
			said := []string{}
			for _, m := range in.Messages {
				if m.Role == "tool" {
					said = append(said, m.Content)
				}
			}
			for i, want := range []string{`"id":"q1-1"`, `"id":"q1-2"`, `"id":"dog"`, `"known":true`, `"forgotten":"Has a car"`, `"forgotten":"Likes tea"`, `not_found`} {
				if !strings.Contains(said[i], want) {
					t.Errorf("result %d: %s", i+1, said[i])
				}
			}
			sendChunks(w, "Noted.")
		default:
			if strings.Contains(in.said(), `"memory"`) {
				t.Error("an old message has the memory of then")
			}
			sendChunks(w, "Fine.")
		}
	})
	if p := personalOf(t, mux); p.Instructions != "" || !p.Remember || len(p.Memories) != 0 {
		t.Fatalf("a new workspace has %+v", p)
	}
	call(t, mux, "PUT", "/api/ai/personal", map[string]any{"instructions": " Use metric units. "}, 200)
	call(t, mux, "PUT", "/api/ai/memories/dog", MemoryText{Text: "Has a dog"}, 200)
	call(t, mux, "PUT", "/api/ai/memories/car", MemoryText{Text: "Has a car"}, 200)

	q := snapshot("q1", "one two")
	q.ConversationID = "chat"
	_, final := runEvents(t, mux, q)
	want := []Remembered{{ID: "q1-1", Text: "Likes slow films"}, {ID: "dog", Text: "Has a dog called Bo"}, {ID: "car", Text: "Has a car", Forgotten: true}}
	if final.Reply != "Noted." || !reflect.DeepEqual(final.Remembered, want) || len(final.Activity) > 0 {
		t.Fatalf("%+v", final)
	}
	if got := linesOf(personalOf(t, mux)); !reflect.DeepEqual(got, []string{"Has a dog called Bo", "Likes slow films"}) {
		t.Fatal(got)
	}

	// The chat shows the lines as they are now.
	call(t, mux, "PUT", "/api/ai/memories/q1-1", MemoryText{Text: "Likes very slow films"}, 200)
	call(t, mux, "DELETE", "/api/ai/memories/dog", nil, 204)
	var chats []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats); err != nil {
		t.Fatal(err)
	}
	want = []Remembered{{ID: "q1-1", Text: "Likes very slow films"}, want[2]}
	if got := chats[0].Messages[1].Remembered; !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
	s.warm = 0
	q.ID = "q2"
	runEvents(t, mux, q)
}

func TestAMemoryCanHaveDetails(t *testing.T) {
	step := 0
	_, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if !in.offers("read_memory") {
			t.Error("the details can't be read")
		}
		switch step++; step {
		case 1:
			if want := []known{{ID: "dog", Text: "Has a dog"}, {ID: "minutes", Text: "How I write minutes", More: true}}; !reflect.DeepEqual(in.Memory, want) {
				t.Errorf("memory %v", in.Memory)
			}
			if strings.Contains(in.Messages[len(in.Messages)-1].Content, "Decisions first") {
				t.Error("the details went along with the message")
			}
			sendCalls(w, []toolCall{
				toolCallOf("1", "read_memory", `{"id":"minutes"}`),
				toolCallOf("2", "read_memory", `{"id":"nothing"}`),
				toolCallOf("3", "remember", `{"text":"How I write my minutes","id":"minutes"}`),
				toolCallOf("4", "remember", `{"text":"Has a dog","details":"Bo is a beagle.\n"}`),
				toolCallOf("5", "remember", `{"text":"Has a dog","details":"Bo is a beagle."}`),
			})
		default:
			if said := in.results(); !strings.Contains(said[0], `Decisions first.\n\n- Then tasks`) || !strings.Contains(said[1], "not_found") || !strings.Contains(said[4], `"known":true`) {
				t.Errorf("results %q", said)
			}
			sendChunks(w, "Fine.")
		}
	})
	details := " Decisions first.\r\n\r\n- Then tasks\n"
	call(t, mux, "PUT", "/api/ai/memories/dog", MemoryText{Text: "Has a dog"}, 200)
	call(t, mux, "PUT", "/api/ai/memories/minutes", MemoryText{Text: "Minutes", Details: &details}, 200)
	// Details that are left out stay.
	var saved Memory
	if err := json.Unmarshal(call(t, mux, "PUT", "/api/ai/memories/minutes", MemoryText{Text: "How I write minutes"}, 200), &saved); err != nil || saved.Details != "Decisions first.\n\n- Then tasks" {
		t.Fatalf("%+v %v", saved, err)
	}

	q := snapshot("q", "one two")
	q.ConversationID = "chat"
	_, final := runEvents(t, mux, q)
	want := []Remembered{{ID: "minutes", Text: "How I write my minutes", Details: saved.Details}, {ID: "dog", Text: "Has a dog", Details: "Bo is a beagle."}}
	if !reflect.DeepEqual(final.Remembered, want) {
		t.Errorf("%+v", final.Remembered)
	}
	if want := []Activity{{Kind: ActivityKindRead, Text: "Read memory", Note: "How I write minutes"}}; !reflect.DeepEqual(final.Activity, want) {
		t.Errorf("%+v", final.Activity)
	}
	p := personalOf(t, mux)
	if p.Memories[0].Details != "Bo is a beagle." || p.Memories[1].Details != saved.Details || p.Memories[1].Text != "How I write my minutes" {
		t.Errorf("%+v", p.Memories)
	}
	var chats []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats); err != nil || !reflect.DeepEqual(chats[0].Messages[1].Remembered, want) {
		t.Errorf("%+v %v", chats, err)
	}
}

func TestAChangeOfOneMemoryLosesNoOther(t *testing.T) {
	s, _, mux := fixture(t, nil)
	for id, text := range map[string]string{"dog": "Has a dog", "cat": "Has a cat"} {
		call(t, mux, "PUT", "/api/ai/memories/"+id, MemoryText{Text: text}, 200)
	}
	w := prepared(t, s, snapshot("q", "one two"))
	for _, step := range []struct{ args, result string }{
		{`{"id":"dog","details":"Bo is a beagle."}`, `{"id":"dog"}`},
		{`{"id":"dog","text":"Has a cat"}`, `"code":"exists"`},
		{`{"id":"cat","details":" "}`, `{"forgotten":"Has a cat"}`},
	} {
		if got := use(t, w, "remember", step.args); !strings.Contains(got, step.result) {
			t.Errorf("%s: %s", step.args, got)
		}
	}
	if len(w.lines) != 1 || w.lines[0].Text != "Has a dog" || w.lines[0].Details != "Bo is a beagle." {
		t.Errorf("%+v", w.lines)
	}
}

func TestMemoriesFromBeforeDetailsStay(t *testing.T) {
	s, _, mux := fixture(t, nil)
	if _, err := s.db.Exec(`ALTER TABLE ai_memories DROP COLUMN details; INSERT INTO ai_memories(id,text,at) VALUES ('tea','Likes tea',0)`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := openMemory(s.db); err != nil {
			t.Fatal(err)
		}
	}
	if got := linesOf(personalOf(t, mux)); !reflect.DeepEqual(got, []string{"Likes tea"}) {
		t.Fatal(got)
	}
	if w := prepared(t, s, snapshot("q", "one two")); w.hasDetails() {
		t.Error("there are no details")
	} else if _, ok := w.tool("read_memory"); ok {
		t.Error("there is nothing to read")
	}
}

func TestWhatTheOwnerDeletedStaysDeleted(t *testing.T) {
	var mux http.Handler
	first := true
	_, _, mux = fixture(t, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
		if first {
			first = false
			sendTool(w, "1", "remember", `{"text":"Has two dogs","id":"dog"}`)
			return
		}
		call(t, mux, "DELETE", "/api/ai/memories/dog", nil, 204)
		sendChunks(w, "Noted.")
	})
	call(t, mux, "PUT", "/api/ai/memories/dog", MemoryText{Text: "Has a dog"}, 200)
	runEvents(t, mux, snapshot("q", "one two"))
	if got := linesOf(personalOf(t, mux)); len(got) > 0 {
		t.Fatal(got)
	}
}

// A run can take hours. What the owner writes into a line meanwhile is newer than what
// the assistant read there.
func TestWhatTheOwnerWroteMeanwhileStays(t *testing.T) {
	for _, args := range []string{`{"id":"home","text":"Lives in Rome"}`, `{"id":"home"}`} {
		var mux http.Handler
		round := 0
		_, _, mux = fixture(t, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
			if round++; round == 1 {
				time.Sleep(2 * time.Millisecond) // The table has the time in milliseconds.
				call(t, mux, "PUT", "/api/ai/memories/home", map[string]string{"text": "Lives in Oslo", "details": "Since May."}, 200)
				sendTool(w, "1", "remember", args)
				return
			}
			sendChunks(w, "Noted.")
		})
		call(t, mux, "PUT", "/api/ai/memories/home", map[string]string{"text": "Lives in Bonn"}, 200)
		if _, final := runEvents(t, mux, snapshot("moved", "one two")); final.Error != "" {
			t.Fatalf("%+v", final)
		}
		if lines := personalOf(t, mux).Memories; len(lines) != 1 || lines[0].Text != "Lives in Oslo" || lines[0].Details != "Since May." {
			t.Errorf("%s: %+v", args, lines)
		}
	}
}

func TestTheMemoryCanBeTurnedOff(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if in.offers("remember") || !strings.Contains(in.Messages[0].Content, "turned off") {
			t.Error("the assistant can still remember")
		}
		if len(in.Memory) != 1 {
			t.Error("what the owner wrote down is missing")
		}
		sendChunks(w, "Fine.")
	})
	call(t, mux, "PUT", "/api/ai/memories/tea", MemoryText{Text: "Likes tea"}, 200)
	call(t, mux, "PUT", "/api/ai/personal", map[string]any{"remember": false}, 200)
	runEvents(t, mux, snapshot("q", "one two"))

	call(t, mux, "PUT", "/api/ai/personal", map[string]any{"remember": true}, 200)
	comment := prepared(t, s, snapshot("q2", "one two"))
	comment.ThreadID = "thread"
	if _, ok := comment.tool("remember"); ok {
		t.Error("nobody would see what a comment made it remember")
	}
}

func TestTheMemoryHasLimits(t *testing.T) {
	s, _, mux := fixture(t, nil)
	call(t, mux, "PUT", "/api/ai/personal", map[string]any{"instructions": strings.Repeat("é", maxInstructions)}, 200)
	call(t, mux, "PUT", "/api/ai/personal", map[string]any{"instructions": strings.Repeat("a", maxInstructions+1)}, 400)
	call(t, mux, "PUT", "/api/ai/memories/a", MemoryText{Text: " \n"}, 400)
	call(t, mux, "PUT", "/api/ai/memories/a", MemoryText{Text: strings.Repeat("a", maxMemory+1)}, 400)
	long := strings.Repeat("a", maxDetails+1)
	call(t, mux, "PUT", "/api/ai/memories/a", MemoryText{Text: "Too long", Details: &long}, 400)
	if _, err := s.db.Exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO ai_memories(id,text,at) SELECT 'm'||i,'Line '||i,0 FROM n`, maxMemories); err != nil {
		t.Fatal(err)
	}
	call(t, mux, "PUT", "/api/ai/memories/new", MemoryText{Text: "One more"}, 409)
	call(t, mux, "PUT", "/api/ai/memories/m1", MemoryText{Text: "Changed"}, 200)
	w := prepared(t, s, snapshot("q", "one two"))
	if got := use(t, w, "remember", `{"text":"One more"}`); !strings.Contains(got, "full") {
		t.Error(got)
	}
}

func toolCallOf(id, name, args string) toolCall {
	c := toolCall{ID: id, Type: "function"}
	c.Function.Name, c.Function.Arguments = name, args
	return c
}
