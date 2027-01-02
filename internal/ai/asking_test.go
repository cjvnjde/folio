package ai

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const done = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n"

func TestAskingAgain(t *testing.T) {
	calls := 0
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch calls++; calls {
		case 1:
			w.WriteHeader(http.StatusServiceUnavailable)
		case 2:
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(http.StatusTooManyRequests)
		case 3: // cut off in the middle
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hal\"}}]}\n\n")
		case 4: // as OpenRouter tells it after the start
			fmt.Fprint(w, "data: {\"error\":{\"code\":502,\"message\":\"gone\"},\"choices\":[{\"delta\":{\"content\":\"\"},\"finish_reason\":\"error\"}]}\n\n")
		default:
			sendChunks(w, "Whole.")
		}
	})
	_, e := runEvents(t, mux, snapshot("again", "one two"))
	text := string(call(t, mux, "GET", "/api/ai/runs/again/events", nil, 200))
	if e.Error != "" || e.Reply != "Whole." || calls != 5 || !strings.Contains(text, "Trying again") {
		t.Errorf("%d calls: %+v", calls, e)
	}
}

func TestWhatDoesNotPass(t *testing.T) {
	calls, status, code := 0, 0, ""
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls++
		w.WriteHeader(status)
		if status == 200 {
			fmt.Fprintf(w, "data: {\"error\":{\"code\":%s,\"message\":\"synthetic\"}}\n\n", code)
		}
	})
	for _, status = range []int{400, 401, 402, 403, 404} {
		calls = 0
		if _, e := runEvents(t, mux, snapshot(fmt.Sprint("status-", status), "one two")); e.Error == "" || calls != 1 {
			t.Errorf("%d: %d calls, %+v", status, calls, e)
		}
	}
	status = 200
	for _, code = range []string{`400`, `402`, `"401"`} {
		number := strings.Trim(code, `"`)
		calls = 0
		if _, e := runEvents(t, mux, snapshot("inside-"+number, "one two")); !strings.Contains(e.Error, "HTTP "+number) || calls != 1 {
			t.Errorf("%s in the answer: %d calls, %+v", code, calls, e)
		}
	}
}

// Nobody may be there to click Continue when the provider is back.
func TestARunWaitsOutAnOutage(t *testing.T) {
	calls, back, begins := 0, maxTries+5, false
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if calls++; calls > back {
			sendChunks(w, "Here again.")
			return
		}
		if begins {
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hal\"}}]}\n\n")
			return
		}
		w.WriteHeader(500)
	})
	s.pause = 10 * time.Microsecond
	q := snapshot("back", "one two")
	q.Now = "2026-12-28T12:00:00+05:30"
	if _, e := runEvents(t, mux, q); e.Reply != "Here again." || calls != back+1 {
		t.Errorf("%d calls: %+v", calls, e)
	}
	text := string(call(t, mux, "GET", "/api/ai/runs/back/events", nil, 200))
	there := time.Now().In(time.FixedZone("", 5*3600+1800)).Format("15:")
	if !strings.Contains(text, "No answer from the AI provider since "+there) || !strings.Contains(text, " (HTTP 500). Next try at ") {
		t.Errorf("the owner doesn't know why it waits: %s", text)
	}
	// It ends after a day, which is short here.
	calls, back = 0, 1<<30
	if _, e := runEvents(t, mux, snapshot("gone", "one two")); !strings.Contains(e.Error, "HTTP 500") || calls <= maxTries {
		t.Errorf("%d calls: %+v", calls, e)
	}
	// What was written is paid for, also when it never comes to an end.
	calls, begins = 0, true
	if _, e := runEvents(t, mux, snapshot("breaks", "one two")); e.Error != errCut.Error() || calls != maxTries {
		t.Errorf("%d calls: %+v", calls, e)
	}
}

// Comments in the stream only keep the connection open.
func TestAProviderThatOnlySaysThatItWorks(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "text/event-stream")
		for i := 0; ; i++ {
			fmt.Fprint(w, ": PROCESSING\n\n")
			if r.URL.RawQuery == "" && calls == 1 && i%5 == 0 && i < 60 {
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Hm. \"}}]}\n\n")
			}
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
				return
			case <-time.After(5 * time.Millisecond):
			}
		}
	}))
	defer server.Close()
	p := newProvider(settingsFor(server.URL))
	defer p.remove()
	p.silence, p.wordless = time.Minute, 150*time.Millisecond
	req := completionRequest{Model: "synthetic-model", Messages: []message{{Role: "user", Content: "hi"}}}
	began := time.Now()
	out, err := p.complete(t.Context(), req, nil)
	// It goes on as long as it thinks, which is twice as long here.
	if took := time.Since(began); err != errTimeout || !out.begun || took < 300*time.Millisecond {
		t.Errorf("%v after %v, begun: %v", err, took, out.begun)
	}
	if out, err = p.complete(t.Context(), req, nil); err != errTimeout || out.begun {
		t.Errorf("%v, begun: %v", err, out.begun)
	}
}

func TestContinueAfterAnError(t *testing.T) {
	calls, broken := 0, true
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if calls++; calls == 1 {
			sendTool(w, "1", "create_note", `{"path":"New.md","text":"made"}`)
			return
		}
		if broken {
			w.WriteHeader(http.StatusPaymentRequired)
			return
		}
		if !strings.Contains(in.Messages[len(in.Messages)-1].Content, "New.md") {
			t.Error("lost what it did")
		}
		sendChunks(w, "Done.")
	})
	q := snapshot("run", "one two")
	q.ConversationID = "chat"
	if _, e := runEvents(t, mux, q); e.Error == "" || calls != 2 {
		t.Fatalf("%d calls: %+v", calls, e)
	}
	if list := runs(t, mux); len(list) != 1 || list[0].Error == "" {
		t.Fatalf("%+v", list)
	}
	// It is still there after a restart.
	next, fresh := restarted(t, s, store)
	broken = false
	call(t, fresh, "POST", "/api/ai/runs/run/continue", nil, 200)
	if final := followed(t, fresh, "run"); final.Reply != "Done." || len(final.Actions) != 1 || calls != 3 {
		t.Fatalf("%d calls: %+v", calls, final)
	}
	call(t, fresh, "POST", "/api/ai/runs/run/continue", nil, 404)
	if got := next.leftOver(t); got != 0 {
		t.Errorf("%d rows are left", got)
	}
}

func TestAnotherMessageInsteadOfContinue(t *testing.T) {
	broken := true
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if broken && in.Instruction == "Explain" {
			if len(in.Messages) > 2 {
				w.WriteHeader(http.StatusPaymentRequired)
				return
			}
			sendTool(w, "1", "read", `{"id":"Extra.md"}`)
			return
		}
		sendChunks(w, "Fine.")
	})
	for _, chat := range []string{"one", "two"} {
		q := snapshot("run-"+chat, "one two")
		q.ConversationID = chat
		if _, e := runEvents(t, mux, q); e.Error == "" {
			t.Fatalf("%+v", e)
		}
	}
	q := snapshot("next", "one two")
	q.ConversationID, q.Prompt = "one", "Something else"
	if _, e := runEvents(t, mux, q); e.Reply != "Fine." {
		t.Fatalf("%+v", e)
	}
	if list := runs(t, mux); len(list) != 1 || list[0].ID != "run-two" {
		t.Fatalf("%+v", list)
	}
	call(t, mux, "DELETE", "/api/ai/runs/run-two", nil, 204)
	if got := s.leftOver(t); got != 0 {
		t.Errorf("%d rows are left", got)
	}
}

// leftOver counts the runs and steps that the service keeps.
func (s *Service) leftOver(t *testing.T) (rows int) {
	t.Helper()
	if err := s.db.QueryRow(`SELECT (SELECT count(*) FROM ai_runs)+(SELECT count(*) FROM ai_steps)`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestWhatAnAnswerCost(t *testing.T) {
	step := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"1","type":"function","function":{"name":"read","arguments":"{\"id\":\"Extra.md\"}"}}]},"finish_reason":"tool_calls"}]}`+"\n\n")
			fmt.Fprint(w, `data: {"choices":[],"usage":{"prompt_tokens":1000000,"completion_tokens":100000,"prompt_tokens_details":{"cached_tokens":500000}}}`+"\n\ndata: [DONE]\n\n")
		case 2:
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n"+done)
			fmt.Fprint(w, `data: {"choices":[],"usage":{"prompt_tokens":1000000,"completion_tokens":0,"prompt_tokens_details":{"cached_tokens":1000000}}}`+"\n\ndata: [DONE]\n\n")
		case 3:
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n"+done)
			fmt.Fprint(w, `data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"cost":0.25}}`+"\n\ndata: [DONE]\n\n")
		default: // nothing told
			sendChunks(w, "ok")
		}
	})
	cfg := s.Config()
	settings := ModelSettings{Model: cfg.Model, Models: map[string][]string{"synthetic-model": {}, "other-model": {}}, ImageModel: cfg.ImageModel, ImageModels: cfg.ImageModels,
		Prices: map[string]ModelPrice{"synthetic-model": {Read: 2, Written: 10, Cached: new(0.2)}}}
	call(t, mux, "PUT", "/api/ai/models", settings, 200)
	q := snapshot("one", "one two")
	q.ConversationID = "chat"
	_, e := runEvents(t, mux, q)
	// 0.5 million at 2, 1.5 million from the cache at 0.2 and 0.1 million at 10.
	if len(e.Cost) != 1 || e.Cost[0].Calls != 2 || e.Cost[0].Cost == nil || math.Abs(*e.Cost[0].Cost-2.3) > 1e-9 || e.Cost[0].Exact {
		t.Fatalf("%+v", e.Cost)
	}
	q.ID = "two"
	if _, e = runEvents(t, mux, q); len(e.Cost) != 1 || *e.Cost[0].Cost != 0.25 || !e.Cost[0].Exact {
		t.Fatalf("%+v", e.Cost)
	}
	q.ID, q.Model = "three", "other-model"
	if _, e = runEvents(t, mux, q); len(e.Cost) != 1 || e.Cost[0].Cost != nil || e.Cost[0].Read == 0 {
		t.Fatalf("a model without a price: %+v", e.Cost)
	}
	if sum := e.SoFar; sum == nil || math.Abs(sum.Cost-2.55) > 1e-9 || sum.Exact || !sum.AtLeast {
		t.Fatalf("%+v", sum)
	}
	list := messagesOf(t, mux)
	if first := list[3].SoFar; first == nil || math.Abs(first.Cost-2.55) > 1e-9 || first.AtLeast || *list[5].SoFar != *e.SoFar {
		t.Fatalf("%+v", first)
	}
	if len(list) != 6 || len(list[1].Cost) != 1 || list[1].Cost[0].Read != 2_000_000 {
		t.Fatalf("%+v", list)
	}
}

func TestNamesOfModels(t *testing.T) {
	models, err := parseMarket(strings.NewReader(`{
 "reseller": {"models":{"claude-opus-5-6":{"cost":{"input":9,"output":90}},"only-here":{"cost":{"input":1,"output":2}}}},
 "anthropic": {"models":{"claude-opus-5-6":{"cost":{"input":5,"output":25,"cache_read":0.5,"tiers":[{"input":10,"output":40,"tier":{"type":"context","size":200000}}]},"limit":{"context":1000000}}}},
 "plan": {"models":{"free-model":{"cost":{"input":0,"output":0}}}}}`))
	if err != nil {
		t.Fatal(err)
	}
	s, _, _ := fixture(t, nil)
	s.market.models = models
	for name, want := range map[string]float64{
		"anthropic/claude-opus-5.6":          5,
		"claude-opus-5-6":                    5,
		"work/claude-opus-5-6(high)":         5,
		"Claude Opus 5.6":                    5,
		"claude-opus-5-6-20261101":           5,
		"anthropic/claude-opus-5.6:thinking": 5,
		"only-here":                          1,
		"free-model":                         0,
		"claude-opus-5":                      0,
		"my-alias":                           0,
	} {
		p := s.priceOf(t.Context(), name)
		if got := 0.0; p != nil {
			if got = p.Read; got != want {
				t.Errorf("%s: %v, want %v", name, got, want)
			}
		} else if want != 0 {
			t.Errorf("%s has no price", name)
		}
	}
	p := s.priceOf(t.Context(), "claude-opus-5-6")
	if got := p.of(used{Read: 100_000, Cached: 50_000, Written: 10_000}); math.Abs(got-0.525) > 1e-9 {
		t.Error(got)
	}
	if got := p.of(used{Read: 300_000}); math.Abs(got-3) > 1e-9 {
		t.Error("a long request costs more:", got)
	}
}

// A list of prices that never comes keeps only one answer waiting.
func TestAPriceListThatHangs(t *testing.T) {
	var asked atomic.Int32
	list := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		<-r.Context().Done()
	}))
	defer list.Close()
	s, _, _ := fixture(t, nil)
	s.market.url = list.URL
	for range 2 {
		ctx, stop := context.WithTimeout(t.Context(), 50*time.Millisecond)
		s.refreshMarket(ctx)
		stop()
	}
	if asked.Load() != 1 {
		t.Error("asked again within the hour", asked.Load())
	}
}

func TestARemarkBeforeACallNeverShows(t *testing.T) {
	const remark = "I'll read the note first."
	begins, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": remark}}}})
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Messages[len(in.Messages)-1].Role == "tool" {
			sendChunks(w, "It says ", "nothing.")
			return
		}
		// The arguments of a call can take longer to write than a remark may wait.
		fmt.Fprintf(w, "data: %s\n\ndata: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"1\",\"type\":\"function\",\"function\":{\"name\":\"read\",\"arguments\":\"\"}}]}}]}\n\n", begins)
		w.(http.Flusher).Flush()
		time.Sleep(300 * time.Millisecond)
		sendTool(w, "1", "read", `{"id":"Extra.md"}`)
	})
	s.remark = 100 * time.Millisecond
	if streamed, e := runEvents(t, mux, inOwnChat("remark", "chat", "What does it say?")); streamed != "It says nothing." || e.Reply != streamed {
		t.Errorf("%q %+v", streamed, e)
	}
}

func TestTextThatIsNoRemark(t *testing.T) {
	text := ""
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		body, _ := json.Marshal(text)
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s}}]}\n\n", body)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	// Both show while the model still writes: a long text at once, and a short one of a slow
	// model after a while.
	s.remark, text = time.Hour, strings.Repeat("Many words. ", longRemark/12+1)
	stopAt(t, s, mux, inOwnChat("long", "one", "Hello"), "Many words. Many")
	s.remark, text = time.Millisecond, "One moment "
	stopAt(t, s, mux, inOwnChat("slow", "two", "Hello"), "One")
}

func TestAProviderThatIsOffFailsAtOnce(t *testing.T) {
	s, _, _ := providerFixture(t, func(http.ResponseWriter, *http.Request) { t.Error("asked another provider") })
	s.pause = time.Microsecond
	// Also when the owner is gone and Folio would wait for hours.
	for _, patient := range []bool{false, true} {
		_, err := s.complete(t.Context(), completionRequest{Model: "p_gone::m", patient: patient}, nil, func(trouble) {
			t.Error("asked again")
		})
		if err != errProviderOff {
			t.Errorf("patient %v: got %v", patient, err)
		}
	}
}
