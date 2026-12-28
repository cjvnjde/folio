package ai

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

const atTheLimit = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n"

func sendPart(w http.ResponseWriter, delta string) {
	fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{%s}}]}\n\n%s", delta, atTheLimit)
}

func TestAnAnswerThatIsLongerThanTheModelWritesAtOnce(t *testing.T) {
	calls := 0
	var next string
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1].Content
		switch calls++; calls {
		case 1:
			sendPart(w, `"content":"The first ha"`)
		case 2:
			if before := in.Messages[len(in.Messages)-2]; before.Role != "assistant" || before.Content != "The first" || !strings.Contains(last, "Go on with the next word") {
				t.Errorf("it doesn't know what to go on from: %+v %s", before, last)
			}
			sendPart(w, `"content":"half and the second,"`)
		case 3:
			w.WriteHeader(502)
		case 4:
			sendChunks(w, "\n", "\nsecond, and the ", "end.") // It can't know what was there.
		default:
			next = in.said()
			sendChunks(w, "ok")
		}
	})
	const whole = "The first half and the second, and the end."
	q := snapshot("long", "one two")
	q.ConversationID = "chat"
	streamed, e := runEvents(t, mux, q)
	if e.Reply != whole || streamed != "The first half and the "+whole || calls != 4 {
		t.Fatalf("%d calls, %q: %+v", calls, streamed, e)
	}
	// Later, the chat has only the whole answer.
	s, mux = restarted(t, s, store)
	s.warm = 0
	q.ID = "next"
	if _, e := runEvents(t, mux, q); e.Reply != "ok" || !strings.HasSuffix(next, "assistant "+whole) || strings.Count(next, "The first") != 1 || strings.Contains(next, "comes from Folio") {
		t.Errorf("%+v %s", e, next)
	}
}

func TestACallThatIsCutOff(t *testing.T) {
	calls := 0
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1].Content
		switch calls++; calls {
		case 1:
			sendPart(w, `"reasoning_content":"So much to think about"`)
		case 2:
			if !strings.Contains(last, "Think less") {
				t.Error(last)
			}
			sendPart(w, `"tool_calls":[{"index":0,"id":"a","type":"function","function":{"name":"create_note","arguments":"{\"path\":\"Other one.md\",\"text\":\"\"}"}},{"index":1,"id":"b","type":"function","function":{"name":"create_note","arguments":"{\"path\":\"New.md\",\"te"}}]`)
		case 3:
			if !strings.Contains(last, "none of the calls of that step was made") {
				t.Error(last)
			}
			sendTool(w, "c", "create_note", `{"path":"New.md","text":"short"}`)
		default:
			sendChunks(w, "Done.")
		}
	})
	if _, e := runEvents(t, mux, inOwnChat("cut", "chat", "Write it")); e.Reply != "Done." || len(e.Actions) != 1 || calls != 4 {
		t.Fatalf("%d calls: %+v", calls, e)
	}
}

// What came before the calls belongs to the answer too: the owner has read it.
func TestCallsInTheMiddleOfALongAnswer(t *testing.T) {
	calls := 0
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch calls++; calls {
		case 1:
			sendPart(w, `"content":"First. "`)
		case 2:
			sendTool(w, "1", "read", `{"id":"Extra.md"}`)
		default:
			sendChunks(w, "Second.")
		}
	})
	streamed, e := runEvents(t, mux, inOwnChat("middle", "chat", "Write it"))
	// The browser forgets the text when it shows what the calls do.
	if e.Reply != "First.\n\nSecond." || streamed != "First. "+e.Reply {
		t.Fatalf("%q %+v", streamed, e)
	}
}

func TestAnAnswerWithoutAnEnd(t *testing.T) {
	calls, delta := 0, `"content":"more "`
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls++
		sendPart(w, delta)
	})
	if _, e := runEvents(t, mux, inOwnChat("endless", "chat", "Write it")); e.Reply != strings.Repeat("more ", mostParts) || calls != mostParts {
		t.Errorf("%d calls: %+v", calls, e)
	}
	calls, delta = 0, `"reasoning_content":"Hm"`
	if _, e := runEvents(t, mux, inOwnChat("thinks", "other", "Write it")); e.Error != errIncomplete.Error() || calls != brokenTries {
		t.Errorf("%d calls: %+v", calls, e)
	}
}

func TestALongAnswerGoesOnAfterARestart(t *testing.T) {
	calls := 0
	waiting := make(chan struct{})
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch calls++; calls {
		case 1:
			sendPart(w, `"content":"One, "`)
		case 2:
			close(waiting)
			<-r.Context().Done()
		default:
			if before := in.Messages[len(in.Messages)-2].Content; before != "One," {
				t.Error(before)
			}
			sendChunks(w, "two.")
		}
	})
	call(t, mux, "POST", "/api/ai/runs", inOwnChat("long", "chat", "Count"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	if final := followed(t, fresh, "long"); final.Reply != "One, two." || calls != 3 {
		t.Fatalf("%d calls: %+v", calls, final)
	}
}

func TestTheWordThatCanBeHalf(t *testing.T) {
	for text, want := range map[string]string{
		"They are par":                    "They are ",
		"They are part.":                  "They are ",
		"They are part. ":                 "They are ",
		"One.\n\nTwo":                     "One.\n\n",
		"One.\n\nTwo\n":                   "One.\n\n",
		"Whole":                           "Whole", // The first word would leave nothing.
		"":                                "",
		"これは長い文章です":                       "これは長い文章です",
		"A " + strings.Repeat("long", 50): "A " + strings.Repeat("long", 50),
	} {
		if got := text[:len(text)-openWord(text)]; got != want {
			t.Errorf("%q: %q instead of %q", text, got, want)
		}
	}
}

func TestACodeBlockThatIsCutOff(t *testing.T) {
	var parts [][]string
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		part := parts[0]
		if parts = parts[1:]; len(parts) > 0 {
			sendPart(w, part[0])
			return
		}
		sendChunks(w, part...)
	})
	const begin = "\"content\":\"Here:\\n```go\\nfunc a() {\\n\\tre\""
	for id, next := range map[string]struct {
		part []string
		want string
	}{
		"opens-it-again": {[]string{"\n", "``", "`go", "\n\t", "return\n}\n```"}, "return\n}\n```"},
		"goes-on":        {[]string{"re", "turn\n}\n```\n\nDone."}, "return\n}\n```\n\nDone."},
		"closes-it":      {[]string{"```\n", "\nDone."}, "```\n\nDone."},
		"says-little":    {[]string{"``", "`"}, "```"},
	} {
		parts = [][]string{{begin}, next.part}
		streamed, e := runEvents(t, mux, inOwnChat(id, id, "Write it"))
		if want := "Here:\n```go\nfunc a() {\n\t" + next.want; e.Reply != want || streamed != want {
			t.Errorf("%s: %q, streamed %q, %+v", id, e.Reply, streamed, e)
		}
	}
}

func TestPartsOfAnAnswer(t *testing.T) {
	for _, tc := range []struct{ text, part, want string }{
		{"", "All", "All"},
		{"They are ", " part.", "They are part."},
		{"They are ", "\n\npart.", "They are part."},
		{"One.\n\n", "Two", "One.\n\nTwo"},
		{"長い文章", "です", "長い文章です"},
		{"| Owl | 1 m |\n| Common starling | ", "| Common starling | 0.4 m |", "| Owl | 1 m |\n| Common starling | 0.4 m |"},
		{"| Owl | 1 m |\n| Starling | ", "0.4 m |", "| Owl | 1 m |\n| Starling | 0.4 m |"},
		{"- Song\n  - **Chickadee:** its familiar ", "- **Chickadee:** its “dee”", "- Song\n  - **Chickadee:** its “dee”"},
		{"I want\na ", "apple", "I want\na apple"},
		{"\ta, b := ", "a, b", "\ta, b := a, b"},
		{"more ", "more ", "more more "},
	} {
		if p := (pieces{text: tc.text}); p.all(tc.part) != tc.want {
			p.text = tc.text
			t.Errorf("%q and %q: %q", tc.text, tc.part, p.all(tc.part))
		}
	}
}
