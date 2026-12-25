package ai

import (
	"encoding/json/v2"
	"net/http"
	"reflect"
	"strings"
	"testing"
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
	_, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		system := in.Messages[0].Content
		if !strings.Contains(system, "Use metric units.") || !in.offers("remember") {
			t.Error("the instructions of the owner or the tools are missing")
		}
		switch step++; step {
		case 1:
			if want := []known{{"dog", "Has a dog"}, {"car", "Has a car"}}; !reflect.DeepEqual(in.Memory, want) {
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
	call(t, mux, "PUT", "/api/ai/memories/dog", MemoryText{"Has a dog"}, 200)
	call(t, mux, "PUT", "/api/ai/memories/car", MemoryText{"Has a car"}, 200)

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
	call(t, mux, "PUT", "/api/ai/memories/q1-1", MemoryText{"Likes very slow films"}, 200)
	call(t, mux, "DELETE", "/api/ai/memories/dog", nil, 204)
	var chats []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats); err != nil {
		t.Fatal(err)
	}
	want = []Remembered{{ID: "q1-1", Text: "Likes very slow films"}, want[2]}
	if got := chats[0].Messages[1].Remembered; !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
	q.ID = "q2"
	runEvents(t, mux, q)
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
	call(t, mux, "PUT", "/api/ai/memories/dog", MemoryText{"Has a dog"}, 200)
	runEvents(t, mux, snapshot("q", "one two"))
	if got := linesOf(personalOf(t, mux)); len(got) > 0 {
		t.Fatal(got)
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
	call(t, mux, "PUT", "/api/ai/memories/tea", MemoryText{"Likes tea"}, 200)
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
	call(t, mux, "PUT", "/api/ai/memories/a", MemoryText{" \n"}, 400)
	call(t, mux, "PUT", "/api/ai/memories/a", MemoryText{strings.Repeat("a", maxMemory+1)}, 400)
	if _, err := s.db.Exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?) INSERT INTO ai_memories(id,text,at) SELECT 'm'||i,'Line '||i,0 FROM n`, maxMemories); err != nil {
		t.Fatal(err)
	}
	call(t, mux, "PUT", "/api/ai/memories/new", MemoryText{"One more"}, 409)
	call(t, mux, "PUT", "/api/ai/memories/m1", MemoryText{"Changed"}, 200)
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
