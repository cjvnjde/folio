package ai

import (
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

// What every message costs before anyone said something. A topic of the guide is
// the place for more: contributing/tools.md.
func TestTheFixedTextStaysSmall(t *testing.T) {
	s, _, _ := fixture(t, nil)
	w := prepared(t, s, snapshot("size", "one two"))
	w.studio = s.studio()
	w.recall()
	specs, err := w.toolSpecs()
	if err != nil {
		t.Fatal(err)
	}
	size := len(w.instructions())
	for _, spec := range specs {
		size += len(spec.Name) + len(spec.Description) + len(spec.Parameters)
	}
	if size > 34<<10 {
		t.Errorf("each message starts with %d bytes", size)
	}
}

func TestATopicBringsItsTools(t *testing.T) {
	canvas, _ := tools.TopicNamed("canvas")
	round := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		round++
		last := in.Messages[len(in.Messages)-1].Content
		known, has := strings.Contains(in.Messages[0].Content, canvas.Text), in.offers("edit_canvas")
		switch round {
		case 1:
			if known || has || !in.offers("guide") {
				t.Error("loaded a topic that nobody asked for")
			}
			sendTool(w, "1", "edit_canvas", `{"name":"Plan","add":[]}`)
		case 2:
			if !strings.Contains(last, "guide_first") {
				t.Error(last)
			}
			sendTool(w, "2", "guide", `{"topic":"canvas"}`)
		case 3:
			if known || !has || !strings.Contains(last, "Plan the whole layout") {
				t.Errorf("the topic came without its text or tools: %v %s", has, last)
			}
			sendTool(w, "3", "guide", `{"topic":"canvas"}`)
		case 4:
			if !strings.Contains(last, "You have this already") {
				t.Error(last)
			}
			sendChunks(w, "ok")
		default: // the next message
			if !known || !has {
				t.Error("the chat forgot its topic")
			}
			if said := in.said(); strings.Contains(said, "Plan the whole layout") {
				t.Error("the topic is there twice")
			}
			sendChunks(w, "ok")
		}
	})
	s.warm = 0
	q := snapshot("first", "one two")
	q.ConversationID, q.Prompt = "chat", "Покажи план поїздки як схему"
	for _, id := range []string{"first", "second"} {
		q.ID = id
		if _, e := runEvents(t, mux, q); e.Reply != "ok" {
			t.Fatalf("%+v", e)
		}
	}
}

func TestTopicsThatNobodyHasToAskFor(t *testing.T) {
	s, _, _ := fixture(t, nil)
	for name, tc := range map[string]struct {
		text   string
		change func(*RunRequest)
		want   []string
	}{
		"a plain request":     {"one two", func(q *RunRequest) {}, nil},
		"words of the owner":  {"one two", func(q *RunRequest) { q.Prompt = "Draw it" }, []string{"canvas"}},
		"something in a note": {"```html-embed\n<p>\n```", func(q *RunRequest) {}, []string{"widgets"}},
		"outside of what is selected": {"one\n![Plan](Plan.excalidraw)", func(q *RunRequest) {
			q.Selection = &Selection{From: 0, To: 3, Quote: "one"}
		}, nil},
		"a link to a comment": {"one two", func(q *RunRequest) { q.Prompt = "Compare with /n/main#comment-a" }, []string{"comments"}},
		"in one of several passages": {"one ![Plan](Plan.excalidraw)", func(q *RunRequest) {
			q.Passages = []Passage{{ID: 1, From: 0, To: 3, Quote: "one"}, {ID: 2, From: 4, To: 28, Quote: "![Plan](Plan.excalidraw)"}}
		}, []string{"canvas"}},
	} {
		q := snapshot("topics", tc.text)
		tc.change(&q)
		w := prepared(t, s, q)
		w.recall()
		if !slices.Equal(w.topics, tc.want) {
			t.Errorf("%s: %q", name, w.topics)
		}
	}
}

// longChat has turns with this many bytes in each answer.
func longChat(t *testing.T, mux http.Handler, turns int) RunRequest {
	t.Helper()
	q := snapshot("turn", "one two")
	q.ConversationID = "chat"
	for i := range turns {
		q.ID, q.Prompt = fmt.Sprint("turn-", i), fmt.Sprint("question ", i)
		if _, e := runEvents(t, mux, q); e.Error != "" {
			t.Fatal(e.Error)
		}
	}
	return q
}

func messagesOf(t *testing.T, mux http.Handler) []ChatMessage {
	t.Helper()
	var chats []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/main/chat", nil, 200), &chats); err != nil || len(chats) != 1 {
		t.Fatal(chats, err)
	}
	return chats[0].Messages
}

func TestAChatIsSentAsAWhole(t *testing.T) {
	var said string
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		said = in.said()
		sendChunks(w, "answer to "+in.Instruction+strings.Repeat(" word", 400))
	})
	longChat(t, mux, 21)
	for i := range 20 {
		if !strings.Contains(said, fmt.Sprintf(`"question %d"`, i)) || !strings.Contains(said, fmt.Sprintf("answer to question %d ", i)) {
			t.Fatalf("message %d is missing", i)
		}
	}
	if strings.Contains(said, "one two") {
		t.Error("earlier messages have an old text of the page")
	}
}

func TestCompactingAChat(t *testing.T) {
	var said, material string
	summaries := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Messages[0].Content == compactPolicy {
			summaries++
			material = in.Messages[1].Content
			sendChunks(w, fmt.Sprintf("summary %d", summaries))
			return
		}
		said = in.said()
		sendChunks(w, "answer to "+in.Instruction)
	})
	last := func() string {
		parent, err := s.parentOf(RunRequest{DocumentID: "main", ConversationID: "chat"})
		if err != nil {
			t.Fatal(err)
		}
		return parent
	}
	compact := func(want Compacted) {
		t.Helper()
		turns, _, _, err := s.prior(t.Context(), last(), "synthetic-model")
		if err != nil || !compactable(turns) {
			t.Fatal(turns, err)
		}
		if turns, err = s.compact(t.Context(), &work{RunRequest: RunRequest{Model: "synthetic-model"}}, turns, room(usualWindow), 0); err != nil || len(turns) != 1 || *turns[0].compacted() != want {
			t.Fatal(turns, err)
		}
		if turns, _, _, err = s.prior(t.Context(), last(), "synthetic-model"); err != nil || compactable(turns) {
			t.Fatal("nothing is left to summarize", turns, err)
		}
	}
	q := longChat(t, mux, 3)
	compact(Compacted{"turn-2-ai", "summary 1"})
	if !strings.Contains(material, "question 0") || !strings.Contains(material, "answer to question 2") {
		t.Error(material)
	}
	if all := messagesOf(t, mux); len(all) != 6 || all[5].Summary != "summary 1" || all[3].Summary != "" {
		t.Errorf("the owner lost messages: %+v", all)
	}
	q.ID, q.Prompt = "next", "go on"
	runEvents(t, mux, q)
	if want := "user {\"summary\":\"summary 1\",\"instruction\":\"question 2\"}\nassistant answer to question 2"; said != want {
		t.Errorf("got %s", said)
	}
	compact(Compacted{"next-ai", "summary 2"})
	if !strings.Contains(material, `"summary":"summary 1"`) || !strings.Contains(material, "go on") || strings.Contains(material, "question 1") {
		t.Errorf("the second summary has to start from the first: %s", material)
	}
}

func TestALongChatIsCompactedByItself(t *testing.T) {
	var said string
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Messages[0].Content == compactPolicy {
			sendChunks(w, "summary")
			return
		}
		said = in.said()
		sendChunks(w, "answer to "+in.Instruction+strings.Repeat(" word", 4000))
	})
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 32_000}})
	longChat(t, mux, 8)
	var marked []string
	for _, m := range messagesOf(t, mux) {
		if m.Summary != "" {
			marked = append(marked, m.ID)
		}
	}
	if len(marked) == 0 || !strings.HasPrefix(said, `user {"summary":"summary"`) || !strings.Contains(said, `"question 6"`) || strings.Contains(said, `"question 0"`) {
		t.Errorf("%q %.200s", marked, said)
	}
	if size := len(said) / tokenBytes; size > room(32_000) {
		t.Errorf("still %d tokens", size)
	}
}

func TestAChatThatTheProviderFindsTooLong(t *testing.T) {
	full := true
	var events []RunEvent
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch {
		case in.Messages[0].Content == compactPolicy:
			sendChunks(w, "summary")
		case in.Instruction == "question 2" && !strings.Contains(in.said(), "summary"):
			w.WriteHeader(400)
			io.WriteString(w, `{"error":{"code":400,"message":"This endpoint's maximum context length is 9 tokens"}}`)
		case in.Instruction == "alone" && full:
			w.WriteHeader(413)
			io.WriteString(w, `{"error":{"code":"context_length_exceeded"}}`)
		default:
			sendChunks(w, "ok")
		}
	})
	q := longChat(t, mux, 3)
	for line := range strings.SplitSeq(string(call(t, mux, "GET", "/api/ai/runs/turn-2/events", nil, 200)), "\n") {
		var e RunEvent
		if data, ok := strings.CutPrefix(line, "data: "); ok && json.Unmarshal([]byte(data), &e) == nil {
			events = append(events, e)
		}
	}
	if !slices.ContainsFunc(events, func(e RunEvent) bool { return e.Compacted != nil && *e.Compacted == Compacted{"turn-0-ai", "summary"} }) {
		t.Errorf("the browser doesn't know: %+v", events)
	}
	q.ID, q.Prompt, q.ConversationID = "alone", "alone", "other"
	if _, e := runEvents(t, mux, q); e.Error != errTooLong.Error() {
		t.Errorf("%+v", e)
	}
}

func TestATranscriptKeepsWhatStaysTrue(t *testing.T) {
	s, _, _ := fixture(t, nil)
	q := snapshot("kept", "one two")
	q.Theme = ThemeDark
	w := prepared(t, s, q)
	call := toolCall{ID: "a", Type: "function", Extra: []byte(`{"signed":true}`)}
	call.Function.Name, call.Function.Arguments = "read", `{"id":"Other.md"}`
	if _, err := w.addResults(t.Context(), completion{ToolCalls: []toolCall{call}, reasoning: reasoning{Reasoning: "secret thoughts"}}); err != nil {
		t.Fatal(err)
	}
	w.show([]tools.Media{{Path: "cat.png", Type: "image/png", Data: samplePNG}})
	messages, err := w.transcript()
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(messages)
	if err != nil {
		t.Fatal(err)
	}
	for _, gone := range []string{"one two", "dark", "signed", "secret", "base64"} {
		if strings.Contains(string(data), gone) {
			t.Errorf("kept %q in %s", gone, data)
		}
	}
	for _, kept := range []string{"Explain", "not attached", "cat.png"} {
		if !strings.Contains(string(data), kept) {
			t.Errorf("lost %q in %s", kept, data)
		}
	}
	if w.toolHistory[0].ToolCalls[0].Extra == nil {
		t.Error("the run itself still needs what the provider signed")
	}
}

// The room that is left for the answer of a server can be smaller than the mark
// of a cut.
func TestShortenWithHardlyAnyRoom(t *testing.T) {
	for size, want := range map[int]string{0: "…", 1: "…", 2: "…", 3: "…", 4: "a…", 5: "aébc"} {
		if got := shorten("aébc", size); got != want {
			t.Errorf("shorten to %d: %q, want %q", size, got, want)
		}
	}
}

// knows tells whether the model has the text of a topic anywhere.
func (in providerInput) knows(topic string) bool {
	t, _ := tools.TopicNamed(topic)
	return slices.ContainsFunc(in.Messages, func(m providerMessage) bool { return strings.Contains(m.Content, t.Text[:200]) })
}

// A page that is longer than all that the tools returned goes along in the transcript.
// The topic that came with the message does not.
func TestATopicAfterALongPage(t *testing.T) {
	round := 0
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch round++; round {
		case 1:
			sendTool(w, "1", "guide", `{"topic":"canvas"}`)
		case 2:
			sendChunks(w, "ok")
		default:
			if !in.knows("canvas") || !in.offers("edit_canvas") {
				t.Error("the topic is gone")
			}
			sendChunks(w, "ok")
		}
	})
	text := strings.Repeat("A long page about something. ", 800)
	if _, err := store.Apply(vault.Operation{Kind: "edit", EntityID: "main", OpID: "note", DeviceID: "t2", DeviceSequence: 4, BaseRevision: 1, BaseText: new("one two"), Text: text}); err != nil {
		t.Fatal(err)
	}
	q := snapshot("first", text)
	q.BaseRevision, q.ConversationID = 2, "chat"
	runEvents(t, mux, q)
	q.ID = "second"
	runEvents(t, mux, q)
}

func TestATopicAfterASummaryForAMessageThatFailed(t *testing.T) {
	summaries, loaded := 0, false
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch {
		case in.Messages[0].Content == compactPolicy:
			summaries++
			sendChunks(w, "summary")
		case in.Instruction == "fail":
			w.WriteHeader(402)
		case !loaded:
			loaded = true
			sendTool(w, "1", "guide", `{"topic":"canvas"}`)
		default:
			if !in.knows("canvas") {
				t.Errorf("the topic is gone for %q", in.Instruction)
			}
			sendChunks(w, "answer to "+in.Instruction+strings.Repeat(" word", 3200))
		}
	})
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 32_000}})
	q := longChat(t, mux, 4)
	before := summaries
	q.ID, q.Prompt = "failed", "fail"
	runEvents(t, mux, q)
	if before > 0 || summaries == 0 {
		t.Fatal(before, summaries)
	}
	q.ID, q.Prompt = "after", "after"
	runEvents(t, mux, q)
}

// A summary is not made again after a restart, but it was paid for.
func TestWhatASummaryCostAfterARestart(t *testing.T) {
	waiting := make(chan struct{})
	summaries, held := 0, false
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Messages[0].Content == compactPolicy {
			summaries++
			sendChunks(w, "summary")
			return
		}
		if summaries > 0 && !held {
			held = true
			close(waiting)
			<-r.Context().Done()
			return
		}
		sendChunks(w, "answer to "+in.Instruction+strings.Repeat(" word", 3200))
	})
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 32_000}})
	q := longChat(t, mux, 4)
	q.ID, q.Prompt = "long", "long"
	call(t, mux, "POST", "/api/ai/runs", q, 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "long"); summaries == 0 || len(final.Cost) != 1 || final.Cost[0].Calls != summaries+1 {
		t.Fatalf("%d summaries: %+v", summaries, final.Cost)
	}
}
