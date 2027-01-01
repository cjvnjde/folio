package ai

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"reflect"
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
	if size > 43<<10 {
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
	if n := strings.Count(said, "one two"); n != 1 {
		t.Errorf("earlier messages have the page %d times", n)
	}
}

func TestCompactingAChat(t *testing.T) {
	var said, material string
	summaries := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.sums() {
			summaries++
			material = in.said()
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
		turns, _, _, err := s.prior(t.Context(), last(), "synthetic-model", false)
		if err != nil || !compactable(turns) {
			t.Fatal(turns, err)
		}
		w := &work{RunRequest: RunRequest{Model: "synthetic-model"}, earlier: turns}
		if turns, err = s.compact(t.Context(), w, completionRequest{Model: w.Model}, room(usualWindow), 0); err != nil || len(turns) != 1 || !reflect.DeepEqual(*turns[0].compacted(), want) {
			t.Fatal(turns, err)
		}
		if turns, _, _, err = s.prior(t.Context(), last(), "synthetic-model", false); err != nil || compactable(turns) {
			t.Fatal("nothing is left to summarize", turns, err)
		}
	}
	q := longChat(t, mux, 3)
	compact(Compacted{MessageID: "turn-2-ai", Summary: "summary 1"})
	if !strings.Contains(material, "question 0") || !strings.Contains(material, "answer to question 2") {
		t.Error(material)
	}
	if all := messagesOf(t, mux); len(all) != 6 || all[5].Summary != "summary 1" || all[3].Summary != "" {
		t.Errorf("the owner lost messages: %+v", all)
	}
	q.ID, q.Prompt = "next", "go on"
	runEvents(t, mux, q)
	if !strings.HasPrefix(said, `user {"summary":"summary 1","aboutSummary":`) || !strings.HasSuffix(said, `,"instruction":"question 2"}`+"\nassistant answer to question 2") || !strings.Contains(said, searchChats.Name) {
		t.Errorf("got %s", said)
	}
	compact(Compacted{MessageID: "next-ai", Summary: "summary 2"})
	if !strings.Contains(material, `"summary":"summary 1"`) || !strings.Contains(material, "go on") || strings.Contains(material, "question 1") {
		t.Errorf("the second summary has to start from the first: %s", material)
	}
}

// The provider has all of the chat in its cache, but only for a request that starts the
// same. And the model needs what it read as a whole, and not the start of it.
func TestASummaryIsTheNextMessageOfTheChat(t *testing.T) {
	type sentRequest struct {
		Messages []jsontext.Value `json:"messages"`
		Tools    jsontext.Value   `json:"tools"`
		Choice   string           `json:"tool_choice"`
		Effort   string           `json:"reasoning_effort"`
	}
	var requests []sentRequest
	summaries := 0
	s, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var in sentRequest
		if err := json.UnmarshalRead(r.Body, &in); err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(in.Messages) > 0 && strings.Contains(string(in.Messages[0]), "Name a chat by its topic.") {
			sendChunks(w, "Title")
			return
		}
		requests = append(requests, in)
		switch last := string(in.Messages[len(in.Messages)-1]); {
		case strings.Contains(last, "This comes from Folio") && summaries == 0:
			summaries++
			sendTool(w, "no", "read", `{"id":"Extra.md"}`) // Some models can't leave it.
		case strings.Contains(last, "This comes from Folio"):
			summaries++
			sendChunks(w, "All of it.")
		case len(requests) == 1:
			fmt.Fprint(w, `data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.encrypted","index":0,"data":"packed"}]}}]}`+"\n\n")
			sendTool(w, "1", "read", `{"id":"Long.md"}`)
		default:
			fmt.Fprint(w, `data: {"choices":[],"usage":{"prompt_tokens":40000,"completion_tokens":5}}`+"\n\n")
			sendChunks(w, "ok")
		}
	})
	addNotes(t, store, map[string]string{"Long.md": strings.Repeat("Many words.\n", 600) + "the very end"})
	q := snapshot("first", "one two")
	q.ConversationID, q.ReasoningEffort = "chat", "low"
	runEvents(t, mux, q)
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 50_000}})
	q.ID, q.Prompt = "second", "And then?"
	if _, e := runEvents(t, mux, q); e.Reply != "ok" || summaries != 2 || len(requests) != 5 {
		t.Fatalf("%d summaries in %d requests: %+v", summaries, len(requests), e)
	}
	before, sum, again, after := requests[1], requests[2], requests[3], requests[4]
	n := len(before.Messages)
	if len(sum.Messages) != n+2 || !bytes.Equal(before.Tools, sum.Tools) || before.Effort != sum.Effort || sum.Choice != "" ||
		!slices.EqualFunc(before.Messages, sum.Messages[:n], func(a, b jsontext.Value) bool { return bytes.Equal(a, b) }) {
		t.Errorf("the cache is lost:\n%s\n%s", before.Messages, sum.Messages)
	}
	if all := fmt.Sprintf("%s", sum.Messages); !strings.Contains(all, "the very end") || strings.Contains(all, "And then?") {
		t.Errorf("a summary of something else: %s", all)
	}
	if again.Choice != "none" || !bytes.Equal(again.Tools, sum.Tools) {
		t.Errorf("asked again with %q", again.Choice)
	}
	if all := fmt.Sprintf("%s", after.Messages); !strings.Contains(all, "All of it.") || strings.Contains(all, "the very end") {
		t.Errorf("the chat goes on with %s", all)
	}
}

func TestWarmTopicRecallPreservesSystemPromptCache(t *testing.T) {
	type sentRequest struct {
		Messages []jsontext.Value `json:"messages"`
		Tools    jsontext.Value   `json:"tools"`
	}
	var requests []sentRequest
	_, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var in sentRequest
		if err := json.UnmarshalRead(r.Body, &in); err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if len(in.Messages) > 0 && strings.Contains(string(in.Messages[0]), "Name a chat by its topic.") {
			sendChunks(w, "Title")
			return
		}
		requests = append(requests, in)
		sendChunks(w, "ok")
	})
	q := snapshot("first", "hello there")
	q.ConversationID = "warm-topic-chat"
	if _, e := runEvents(t, mux, q); e.Error != "" {
		t.Fatal(e.Error)
	}
	// Follow-up warm turn triggers the "widgets" guide topic (no extra tools).
	q.ID, q.Prompt = "second", "make an interactive html widget"
	if _, e := runEvents(t, mux, q); e.Error != "" {
		t.Fatal(e.Error)
	}
	if len(requests) != 2 {
		t.Fatalf("expected 2 chat requests, got %d", len(requests))
	}
	if !bytes.Equal(requests[0].Messages[0], requests[1].Messages[0]) {
		t.Fatalf("system prompt mutated on warm topic recall, busting prompt cache")
	}
	if !bytes.Equal(requests[0].Tools, requests[1].Tools) {
		t.Fatalf("tools mutated on warm topic recall")
	}
	var lastMsg struct {
		Content string `json:"content"`
	}
	if err := json.Unmarshal(requests[1].Messages[len(requests[1].Messages)-1], &lastMsg); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(lastMsg.Content, `"guides":{"widgets":`) {
		t.Fatalf("expected widgets guide in turn user message, got %.400s", lastMsg.Content)
	}
}

// After a model that reads more, a chat can be too long for the one that has to
// summarize it. The latest messages are what it goes on from.
func TestAChatThatIsTooLongToSummarizeAtOnce(t *testing.T) {
	const packed = "cGFja2Vk"
	parts := 0
	var last string
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch {
		case in.Instruction == sumUpPolicy:
			t.Error("this can't fit")
			sendChunks(w, "summary")
		case in.sums():
			parts++
			last = in.Messages[1].Content
			sendChunks(w, fmt.Sprint("part ", parts))
		default:
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"reasoning_details\":[{\"type\":\"reasoning.encrypted\",\"index\":0,\"data\":%q}]}}]}\n\n", strings.Repeat(packed, 5000))
			sendChunks(w, "answer to "+in.Instruction+strings.Repeat(" word", 4000))
		}
	})
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 1_000_000}})
	q := longChat(t, mux, 8)
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 32_000}})
	q.ID, q.Prompt = "small", "small"
	if _, e := runEvents(t, mux, q); e.Error != "" || parts < 2 {
		t.Fatalf("%d parts: %+v", parts, e)
	}
	if !strings.Contains(last, fmt.Sprintf(`"summary":"part %d"`, parts-1)) || !strings.Contains(last, "answer to question 6") && !strings.Contains(last, "answer to question 7") {
		t.Errorf("the end of the chat is missing: %.300s", last)
	}
	if strings.Contains(last, packed) {
		t.Error("nobody can read the thinking")
	}
}

func TestWhatDoesNotFitIntoASummary(t *testing.T) {
	long := turn{id: "a", prompt: "first words" + strings.Repeat(" much", 2000) + " last words", reply: "the answer"}
	read := turn{id: "b", transcript: []message{
		{Role: "user", Content: "read them"},
		{Role: "tool", Content: strings.Repeat("result ", 1000)},
	}, prompt: "read them", reply: "done"}
	for name, tc := range map[string]struct {
		turns []turn
		most  int
		want  []string
	}{
		"results get shorter":    {[]turn{read, read, read}, 3000, []string{"read them", "result", "done"}},
		"the middle is left out": {[]turn{long}, 1000, []string{"before", "first words", "…", "last words", "the answer"}},
	} {
		text, err := material("before", tc.turns, tc.most)
		if err != nil || len(text) > tc.most {
			t.Errorf("%s: %d bytes, %v", name, len(text), err)
		}
		for _, want := range tc.want {
			if !strings.Contains(text, want) {
				t.Errorf("%s: no %q in %s", name, want, text)
			}
		}
	}
}

func TestHowMuchGoesToAModel(t *testing.T) {
	for window, want := range map[int]struct{ soft, hard int }{
		32_000:    {24_000, 24_000},
		128_000:   {96_000, 96_000},
		200_000:   {150_000, 150_000},
		256_000:   {192_000, 192_000},
		400_000:   {256_000, 272_000},
		1_000_000: {256_000, 872_000},
		1_050_000: {256_000, 922_000},
	} {
		if got := room(window); got != want.soft {
			t.Errorf("room(%d) = %d, want %d", window, got, want.soft)
		}
		if got := hardRoom(window); got != want.hard {
			t.Errorf("hardRoom(%d) = %d, want %d", window, got, want.hard)
		}
	}
}

// Folio only guesses how long a chat is. The provider counted it with the last answer.
func TestTheNextMessageKnowsWhatTheProviderCounted(t *testing.T) {
	count, summaries := 0, 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.sums() {
			summaries++
			sendChunks(w, "summary")
			return
		}
		if count > 0 {
			fmt.Fprintf(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":%d,\"completion_tokens\":5}}\n\n", count)
		}
		sendChunks(w, "ok")
	})
	s.keepCatalog([]AvailableModel{{ID: "synthetic-model", Window: 64_000}})
	q := longChat(t, mux, 2)
	if summaries != 0 {
		t.Fatal("a short chat was compacted")
	}
	for i, tokens := range []int{60_000, 0} {
		count = tokens
		q.ID, q.Prompt = fmt.Sprint("next-", i), "go on"
		runEvents(t, mux, q)
	}
	if summaries != 1 {
		t.Errorf("%d summaries", summaries)
	}
}

func TestLookingBackAfterASummary(t *testing.T) {
	var results []string
	var said string
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		switch {
		case in.sums():
			sendChunks(w, "summary")
		case in.Instruction == "Read it" && last.Role == "user":
			sendTool(w, "1", "read", `{"id":"Long.md"}`)
		case in.Instruction == "What was it?" && last.Role == "user":
			said = in.said()
			sendMany(w, "search_chats", `{"chat":"this","query":"PURPLE elephant"}`, `{"chat":"this"}`, `{"chat":"this","offset":16384}`, `{"chat":"this","query":"nowhere"}`)
		case in.Instruction == "Too early" && last.Role == "user":
			sendMany(w, "search_chats", `{"chat":"this"}`)
		case last.Role == "tool" && in.Instruction != "Read it":
			for _, m := range in.Messages {
				if m.Role == "tool" && !slices.Contains(results, m.Content) {
					results = append(results, m.Content)
				}
			}
			sendChunks(w, "ok")
		default:
			sendChunks(w, "I read it"+strings.Repeat(" with care", 1200)+".")
		}
	})
	addNotes(t, store, map[string]string{"Long.md": strings.Repeat("An elephant, but not that one.\n", 200) + "The elephant is purple.\nThe end."})
	runEvents(t, mux, inOwnChat("early", "short", "Too early"))
	if len(results) != 1 || !strings.Contains(results[0], "nothing_earlier") {
		t.Fatal(results)
	}
	results = nil
	runEvents(t, mux, inOwnChat("read", "long", "Read it"))
	// Another version of the message, which this chat doesn't go on from.
	if _, err := s.db.Exec(`INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished,passages,outcome) VALUES ('else','','long','The purple elephant again','no',1,1,'','')`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`UPDATE ai_turns SET summary='summary' WHERE request_id='read'`); err != nil {
		t.Fatal(err)
	}
	q := inOwnChat("back", "long", "What was it?")
	q.After = new("read")
	_, e := runEvents(t, mux, q)
	if len(results) != 4 {
		t.Fatalf("%q %+v", results, e)
	}
	if strings.Contains(said, "purple") || !strings.Contains(said, "summary") {
		t.Fatalf("there is nothing to look back for: %s", said)
	}
	var found struct {
		Hits []struct {
			In, Excerpt string
			Offset      int
		} `json:"hits"`
	}
	if err := json.Unmarshal([]byte(results[0]), &found, json.MatchCaseInsensitiveNames(true)); err != nil || len(found.Hits) != 1 || !strings.Contains(found.Hits[0].Excerpt, "The elephant is purple.") || !strings.HasPrefix(found.Hits[0].In, "read ") {
		t.Fatal(results[0], err)
	}
	if found.Hits[0].Offset < 5_000 {
		t.Error("the place of a hit is wrong", found.Hits[0].Offset)
	}
	if !strings.Contains(results[1], "## Owner, ") || !strings.Contains(results[1], `"nextOffset":16384`) || !strings.Contains(results[1], "The elephant is purple.") || !strings.Contains(results[2], `with care."`) {
		t.Errorf("%.300s\n%.300s", results[1], results[2])
	}
	if !strings.Contains(results[3], `"hits":[]`) {
		t.Error(results[3])
	}
	want := Activity{Kind: ActivityKindRead, Text: "Looked back in this chat"}
	if len(e.Activity) != 1 || !reflect.DeepEqual(e.Activity[0], want) {
		t.Errorf("%+v", e.Activity)
	}
}

func TestALongChatIsCompactedByItself(t *testing.T) {
	var said string
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.sums() {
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
		case in.sums():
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
	if !slices.ContainsFunc(events, func(e RunEvent) bool {
		return e.Compacted != nil && reflect.DeepEqual(*e.Compacted, Compacted{MessageID: "turn-0-ai", Summary: "summary"})
	}) {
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
	if w.in.AboutAnchors == "" {
		t.Fatal("the page has no anchors")
	}
	for _, gone := range []string{"one two", "aboutAnchors", "dark", "signed", "secret"} {
		if strings.Contains(string(data), gone) {
			t.Errorf("kept %q in %s", gone, data)
		}
	}
	for _, kept := range []string{"Explain", "not attached", "cat.png:", dataURL("image/png", samplePNG)} {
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
		case in.sums():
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
			sendChunks(w, "answer to "+in.Instruction+strings.Repeat(" word", 2600))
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
		if in.sums() {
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
