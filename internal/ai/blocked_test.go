package ai

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
)

const (
	blockedText   = "The AI provider blocked this answer because of its rules. Try other words or another model."
	blockedAnswer = "data: {\"choices\":[{\"delta\":{\"content\":\"Half a sen\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"content_filter\"}]}\n\n"
)

// The same words are blocked again, and each try is paid.
func TestABlockedAnswerIsAskedOnce(t *testing.T) {
	openAI := func(url string) provider { return newOpenAI(url, "k", "", 1<<20, nil) }
	claude := func(url string) provider { return newAnthropic(url, "k", "", 1<<20, nil) }
	google := func(url string) provider { return newGemini(url+"/v1beta", "k", "", 1<<20, nil) }
	gemini := func(reason string) string {
		return `{"candidates":[{"content":{"role":"model","parts":[{"text":"Half"}]},"finishReason":"` + reason + `"}]}`
	}
	type answer struct {
		name string
		new  func(url string) provider
		// whole is for an answer that is no stream.
		whole bool
		body  string
	}
	cases := []answer{
		{"OpenAI", openAI, false, blockedAnswer},
		{"OpenAI without a stream", openAI, true, `{"choices":[{"message":{"content":"Half"},"finish_reason":"content_filter"}]}`},
		{"Anthropic", claude, false, `data: {"type":"message_start","message":{"id":"m","role":"assistant","usage":{"input_tokens":5,"output_tokens":0}}}

data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Half"}}

data: {"type":"message_delta","delta":{"stop_reason":"refusal"},"usage":{"output_tokens":9}}

data: {"type":"message_stop"}

`},
		{"Anthropic without a stream", claude, true, `{"type":"message","role":"assistant","content":[{"type":"text","text":"Half"}],"stop_reason":"refusal"}`},
		{"a prompt at Gemini", google, false, "data: {\"promptFeedback\":{\"blockReason\":\"SAFETY\"}}\n\n"},
		{"a prompt at Gemini without a stream", google, true, `{"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"}}`},
		{"Gemini without a stream", google, true, gemini("SAFETY")},
		{"Gemini after some text", google, false, "data: " + `{"candidates":[{"content":{"role":"model","parts":[{"text":"Half"}]}}]}` + "\n\ndata: " + `{"candidates":[{"finishReason":"PROHIBITED_CONTENT"}]}` + "\n\n"},
	}
	for _, reason := range []string{"SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION"} {
		cases = append(cases, answer{"Gemini " + reason, google, false, "data: " + gemini(reason) + "\n\n"})
	}
	s, _, _ := providerFixture(t, nil)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			requests := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				w.Header().Set("Content-Type", map[bool]string{true: "application/json", false: "text/event-stream"}[tc.whole])
				io.WriteString(w, tc.body)
			}))
			defer server.Close()
			s.mu.Lock()
			s.providers["p_x"] = &activeProvider{info: ProviderInfo{ID: "p_x", Status: ConnectionStatusActive}, url: server.URL, client: tc.new(server.URL)}
			s.mu.Unlock()
			_, err := s.complete(t.Context(), completionRequest{Model: "p_x::m", patient: true, Messages: []message{{Role: "user", Content: "hi"}}}, nil, nil)
			if err == nil || err.Error() != blockedText || requests != 1 {
				t.Errorf("%d requests: %v", requests, err)
			}
		})
	}
}

// The library for the native protocols has words of its own for some of these reasons.
func TestBlockedInTheWordsOfTheLibrary(t *testing.T) {
	for _, reason := range []string{"content_filter", "refusal", "safety", "recitation", "blocklist", "prohibited_content", "spii"} {
		chunk := func(streamed bool) *schemas.BifrostChatResponse {
			text := "Half"
			choice := schemas.BifrostResponseChoice{FinishReason: &reason}
			if streamed {
				choice.ChatStreamResponseChoice = &schemas.ChatStreamResponseChoice{Delta: &schemas.ChatStreamResponseChoiceDelta{Content: &text}}
			} else {
				choice.ChatNonStreamResponseChoice = &schemas.ChatNonStreamResponseChoice{Message: &schemas.ChatMessage{Content: &schemas.ChatMessageContent{ContentStr: &text}}}
			}
			return &schemas.BifrostChatResponse{Choices: []schemas.BifrostResponseChoice{choice}}
		}
		if err := addBifrostChunkToAssembly(&assembly{remaining: 100, said: func() {}}, chunk(true), nil); err != errBlocked {
			t.Errorf("%s in a stream: %v", reason, err)
		}
		if err := addNonStreamBifrost(&assembly{remaining: 100, said: func() {}}, chunk(false), nil); err != errBlocked {
			t.Errorf("%s: %v", reason, err)
		}
	}
}

// What arrived is kept like that of any other answer that failed.
func TestTheNextMessageKnowsTheBlockedAnswer(t *testing.T) {
	requests, blocked := 0, true
	var last providerInput
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		requests++
		last = in
		if blocked {
			io.WriteString(w, blockedAnswer)
			return
		}
		sendChunks(w, "Fine.")
	})
	q := snapshot("one", "one two")
	q.ConversationID = "chat"
	// The last word waited for its end.
	if text, e := runEvents(t, mux, q); e.Error != blockedText || requests != 1 || text != "Half a " {
		t.Fatalf("%d requests, %q: %+v", requests, text, e)
	}
	blocked = false
	q.ID, q.Prompt = "two", "In other words"
	if _, e := runEvents(t, mux, q); e.Reply != "Fine." {
		t.Fatalf("%+v", e)
	}
	if said := last.said(); !strings.Contains(said, "Half a sen") || !strings.Contains(said, blockedText) {
		t.Error(said)
	}
}

func TestABlockedHelperTellsTheAssistant(t *testing.T) {
	helpers := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		switch {
		case isHelper(in):
			helpers++
			io.WriteString(w, blockedAnswer)
		case last.Role == "user":
			sendTool(w, "h", "ask_helpers", `{"tasks":[{"title":"a","task":"look"}]}`)
		default:
			sendChunks(w, last.Content)
		}
	})
	withRoles(s)
	if _, e := runEvents(t, mux, snapshot("one", "one two")); helpers != 1 || !strings.Contains(e.Reply, blockedText) {
		t.Errorf("%d requests: %+v", helpers, e)
	}
}

func TestABlockedAutomationSaysSo(t *testing.T) {
	requests := 0
	s, _, mux, now := taskFixture(t, taskText, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
		requests++
		io.WriteString(w, blockedAnswer)
	})
	turnOn(t, mux)
	*now = now.Add(24 * time.Hour)
	due(t, s)
	if last := seen(t, mux).Last; requests != 1 || last == nil || !last.Failed || last.Text != blockedText {
		t.Errorf("%d requests: %+v", requests, last)
	}
}

// A summary in parts goes without pictures, and with less of what tools returned.
func TestASummaryInPartsWhenTheChatIsBlocked(t *testing.T) {
	all := false
	atOnce, parts := 0, 0
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch {
		case strings.HasPrefix(in.Instruction, sumUpPolicy):
			atOnce++
			io.WriteString(w, blockedAnswer)
		case in.sums():
			if parts++; all {
				io.WriteString(w, blockedAnswer)
				return
			}
			sendChunks(w, "## Goal\nA summary.")
		default:
			sendChunks(w, "Noted.")
		}
	})
	q := snapshot("one", "one two")
	q.ConversationID = "chat"
	runEvents(t, mux, q)
	all = true
	if got := string(call(t, mux, "POST", "/api/ai/chats/chat/compact", struct{}{}, 502)); atOnce != 1 || parts != 1 || !strings.Contains(got, blockedText) {
		t.Errorf("%d and %d requests: %s", atOnce, parts, got)
	}
	all = false
	if got := string(call(t, mux, "POST", "/api/ai/chats/chat/compact", struct{}{}, 200)); atOnce != 2 || parts != 2 || !strings.Contains(got, "A summary.") {
		t.Errorf("%d and %d requests: %s", atOnce, parts, got)
	}
}

func TestAChatWhoseNameIsBlocked(t *testing.T) {
	var names atomic.Int32
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		if strings.Contains(string(body), titlePolicy[:40]) {
			names.Add(1)
			io.WriteString(w, blockedAnswer)
			return
		}
		sendChunks(w, "Fine.")
	})
	if _, e := runEvents(t, mux, inOwnChat("one", "films", "Slow films?")); e.Error != "" {
		t.Fatalf("%+v", e)
	}
	s.workers.Wait() // The name comes beside the answer.
	if chat := ownChatOf(t, mux, "films"); chat.Title != "" || len(chat.Messages) != 2 || names.Load() != 1 {
		t.Errorf("%q, asked %d times", chat.Title, names.Load())
	}
}

// They come by themselves, so they just don't come.
func TestBlockedWordsSayNothing(t *testing.T) {
	requests := 0
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		requests++
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"content_filter\"}]}\n\n")
	})
	turnOnWords(t, s, mux, "fast")
	if got := string(call(t, mux, "POST", "/api/ai/words", WordsRequest{Before: "Lisbon and Porto are"}, 200)); got != `{"words":""}` || requests != 1 {
		t.Errorf("%d requests: %s", requests, got)
	}
}

// Gemini makes pictures and transcripts with the same request as text.
func TestABlockedPictureAndRecording(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		io.WriteString(w, `{"candidates":[{"content":{"role":"model","parts":[{"text":"Half"}]},"finishReason":"PROHIBITED_CONTENT"}]}`)
	}))
	defer server.Close()
	p := newGemini(server.URL+"/v1beta", "k", "", 1<<20, nil)
	if _, err := p.generateImage(t.Context(), "image", "a cat", nil); err != errBlocked {
		t.Errorf("a picture: %v", err)
	}
	if text, err := p.transcribe(t.Context(), "voice", sound{[]byte("la"), "mp3"}); err != errBlocked {
		t.Errorf("a recording: %q, %v", text, err)
	}
	if requests != 2 {
		t.Errorf("%d requests", requests)
	}
}
