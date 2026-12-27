package ai

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// turnOnWords lets a model suggest words.
func turnOnWords(t *testing.T, s *Service, mux http.Handler, model string) {
	t.Helper()
	choices := s.Config().ModelSettings
	choices.WordsModel = model
	call(t, mux, "PUT", "/api/ai/models", choices, 200)
}

func TestNextWords(t *testing.T) {
	var asked []completionRequest
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var q completionRequest
		if err := json.UnmarshalRead(r.Body, &q); err != nil {
			t.Error(err)
		}
		asked = append(asked, q)
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"content":"are both on the coast."},"finish_reason":"stop"}]}`)
	})
	body := WordsRequest{Title: "Trip", Before: "Lisbon and Porto are", After: "\n\nMore"}
	call(t, mux, "POST", "/api/ai/words", body, 503)

	turnOnWords(t, s, mux, "fast")
	if got := string(call(t, mux, "POST", "/api/ai/words", body, 200)); got != `{"words":" both on the coast."}` {
		t.Error(got)
	}
	if len(asked) != 1 || asked[0].Model != "fast" || asked[0].ReasoningEffort != "none" || asked[0].Messages[0].Content != wordsPolicy ||
		asked[0].Messages[1].Content != "<title>Trip</title>\n<after>\n\nMore</after>\n<before>Lisbon and Porto are</before>" {
		t.Errorf("%+v", asked)
	}
	for _, q := range []WordsRequest{
		{}, {Before: " \n"}, {Before: "a\x00"}, {Before: strings.Repeat("a", maxWordsText+1)}, {Before: "a", Title: strings.Repeat("a", maxWordsTitle+1)},
	} {
		call(t, mux, "POST", "/api/ai/words", q, 400)
	}
	if len(asked) != 1 {
		t.Errorf("invalid requests reached the provider: %d", len(asked)-1)
	}
}

func TestWordsModel(t *testing.T) {
	s, _, mux := providerFixture(t, nil)
	turnOnWords(t, s, mux, "fast")
	choices := s.Config().ModelSettings
	choices.WordsModel = "unknown"
	call(t, mux, "PUT", "/api/ai/models", choices, 400)

	// A page from before an update does not know about it.
	call(t, mux, "PUT", "/api/ai/models", map[string]any{"model": "", "models": map[string]any{}, "imageModel": "", "imageModels": []string{}}, 200)
	if got := s.Config().WordsModel; got != "fast" {
		t.Errorf("got %q", got)
	}
	turnOnWords(t, s, mux, "")
	if got := s.Config().WordsModel; got != "" {
		t.Errorf("got %q", got)
	}
}

func TestWordsOfAModelThatAlwaysThinks(t *testing.T) {
	var efforts []string
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var q completionRequest
		if err := json.UnmarshalRead(r.Body, &q); err != nil {
			t.Error(err)
		}
		efforts = append(efforts, q.ReasoningEffort)
		if q.ReasoningEffort != "" {
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"content":"one two"},"finish_reason":"stop"}]}`)
	})
	turnOnWords(t, s, mux, "fast")
	for range 2 {
		if got := string(call(t, mux, "POST", "/api/ai/words", WordsRequest{Before: "one"}, 200)); got != `{"words":" two"}` {
			t.Error(got)
		}
	}
	if got := strings.Join(efforts, ","); got != "none,," {
		t.Errorf("got %q", got)
	}
}

// A model that does not stop after a line must not keep the owner waiting.
func TestWordsDoNotWaitForMoreLines(t *testing.T) {
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		for _, part := range []string{`\n`, `one`, ` two\n`, `Three`} {
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"%s\"}}]}\n\n", part)
			w.(http.Flusher).Flush()
		}
		<-r.Context().Done()
	})
	turnOnWords(t, s, mux, "fast")
	start := time.Now()
	if got := string(call(t, mux, "POST", "/api/ai/words", WordsRequest{Before: "one"}, 200)); got != `{"words":" two"}` {
		t.Error(got)
	}
	if took := time.Since(start); took > wordsTime/2 {
		t.Errorf("took %s", took)
	}
}

func TestWordsAfter(t *testing.T) {
	long := strings.Repeat("word ", 60)
	for _, test := range []struct{ before, after, said, want string }{
		{"We came home and", "", "and went to bed.", " went to bed."},
		{"We came home and ", "", "and went to bed.", "went to bed."},
		{"We came home and ", "", "went to bed.", "went to bed."},
		{"We went to the ", "", "theater for a play.", "theater for a play."},
		{"She lives in ", "", "India now.", "India now."},
		{"We went to the ", "", "the theater.", "theater."},
		{"It was a beau", "", "beautiful day.", "tiful day."},
		{"First line\n- [ ] Buy", "", "- [ ] Buy milk", " milk"},
		{"Lisbon and Porto are", "", "Lisbon and Porto are cities", " cities"},
		{"we saw Lis", "", "lisbon", "bon"},
		{"In the end,", "", "it worked", " it worked"},
		{"He said (", "", "quietly)", "quietly)"},
		{"He said “", "", "quietly”", "quietly”"},
		{"„Komm“", "", "sagte er", " sagte er"},
		{"It is called “", "", "“called “the City”", "the City”"},
		{"We had", "", "had had enough", " had enough"},
		// The whole of a word that is cut off, after its start.
		{"Please remem", "", "remem remember to call", ""},
		{"In the morning, we", "", "we went home", " went home"},
		{"We compared both", "", "both methods", " methods"},
		{"今天天气", "", "天气很好", "很好"},
		{"今天天气 ", "", "天气很好", "很好"},
		{"今天", "", "今天" + strings.Repeat("天气很好", 20), strings.Repeat("天气很好", 13)},
		// The rest of the word, or the next one?
		{"Buy tick", "", "ets for the concert", ""},
		{"We came home and", "", "and", ""},
		{"We came home and ", "", "and", ""},
		{"We came home and ", "", "", ""},
		{"We came home and", "\n went to bed.", "and went", ""},
		{"a", "", "a one\nTwo", " one"},
		{"a", "", "a " + long, " " + strings.TrimSpace(long[:155])},
	} {
		if got := wordsAfter(test.before, test.after, test.said); got != test.want {
			t.Errorf("%q + %q: got %q, want %q", test.before, test.said, got, test.want)
		}
	}
}

func TestWordsWithTheLeastThinking(t *testing.T) {
	s, _, _ := providerFixture(t, nil)
	s.keepCatalog([]AvailableModel{
		{ID: "unknown"}, {ID: "plain", Levels: []string{}}, {ID: "switch", Levels: []string{"high", "none"}},
		{ID: "small", Levels: []string{"low", "minimal"}}, {ID: "deep", Levels: []string{"high"}},
	})
	for model, want := range map[string]string{"unknown": "none", "plain": "", "switch": "none", "small": "minimal", "deep": ""} {
		if got := s.leastEffort(t.Context(), model); got != want {
			t.Errorf("%s: got %q, want %q", model, got, want)
		}
	}
}

// The owner writes on before the list of models is there. It is for the next pause.
func TestWordsAskForTheListOnce(t *testing.T) {
	var lists atomic.Int32
	come := make(chan struct{})
	s, _, _ := modelFixture(t, func(w http.ResponseWriter, r *http.Request) {
		lists.Add(1)
		select {
		case <-come:
		case <-r.Context().Done():
		}
		io.WriteString(w, `{"data":[{"id":"fast","thinking_levels":["low","minimal"]}]}`)
	})
	for range 3 {
		ctx, stop := context.WithTimeout(t.Context(), 20*time.Millisecond)
		s.leastEffort(ctx, "fast")
		stop()
	}
	close(come)
	if got := s.leastEffort(t.Context(), "fast"); got != "minimal" || lists.Load() != 1 {
		t.Errorf("got %q after %d requests", got, lists.Load())
	}
}
