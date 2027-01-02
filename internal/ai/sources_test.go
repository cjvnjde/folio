package ai

import (
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"folio/internal/document/doctest"
	"folio/internal/pdf/pdftest"
	"folio/internal/tools"
)

// routed makes the provider of a service look like OpenRouter.
func routed(s *Service) {
	s.provider.(*bifrostProvider).router = true
	s.web.SearchElsewhere()
	s.pause = time.Millisecond
}

// sendMany calls a tool once with each of the arguments, all in one step.
func sendMany(w http.ResponseWriter, name string, args ...string) {
	var calls []toolCall
	for i, arguments := range args {
		calls = append(calls, toolCallOf(strconv.Itoa(i), name, arguments))
	}
	sendCalls(w, calls)
}

func TestTheProviderSearches(t *testing.T) {
	var mu sync.Mutex // Both searches come at once.
	var asked []map[string]any
	broken := 0
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var in map[string]any
		if err := json.UnmarshalRead(r.Body, &in); err != nil {
			t.Error(err)
		}
		tool := in["tools"].([]any)[0].(map[string]any)
		if tool["type"] != "openrouter:web_search" {
			messages := in["messages"].([]any)
			last := messages[len(messages)-1].(map[string]any)
			if last["role"] == "user" {
				sendMany(w, "web_search", `{"query":"slow  films","since":"month"}`, `{"query":"second page","page":2}`)
				return
			}
			sendChunks(w, last["content"].(string))
			return
		}
		mu.Lock()
		defer mu.Unlock()
		if asked = append(asked, in); in["tool_choice"] != nil && broken == 0 {
			broken++
			w.WriteHeader(400) // This model can't be told to use a tool.
			return
		}
		if broken++; broken == 2 {
			w.WriteHeader(503)
			return
		}
		var notes []string
		for _, name := range strings.Fields("a a b c d e f g h i j k l") {
			notes = append(notes, `{"type":"url_citation","url_citation":{"url":"https://`+name+`.example/","title":"Page `+name+`","content":"About\n\n`+name+`"}}`)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok","annotations":[{"type":"other"},` + strings.Join(notes, ",") + `]}}],"usage":{"prompt_tokens":100,"completion_tokens":2,"cost":0.001}}`))
	})
	routed(s)
	withRoles(s)
	_, e := runEvents(t, mux, snapshot("find", "one two"))
	if e.Error != "" {
		t.Fatal(e.Error)
	}
	// The second page has what the first one left.
	if want := `{"results":[{"title":"Page k","url":"https://k.example/","content":"About k"},{"title":"Page l","url":"https://l.example/","content":"About l"}]}`; e.Reply != want {
		t.Error(e.Reply)
	}
	var queries []string
	for _, in := range asked {
		if in["model"] != "fast" {
			t.Errorf("searched with %v", in["model"])
		}
		queries = append(queries, in["messages"].([]any)[1].(map[string]any)["content"].(string))
	}
	if all := strings.Join(queries, "\n"); !strings.Contains(all, "slow films (published after ") || !strings.Contains(all, "second page") {
		t.Error(all)
	}
	if want := []ModelCost{{Role: ModelRoleDefault}, {Role: ModelRoleCheap}}; len(e.Cost) != 2 || e.Cost[1].Role != want[1].Role || e.Cost[1].Calls != 2 || *e.Cost[1].Cost != 0.002 {
		t.Errorf("%+v", e.Cost)
	}
	if want := (Activity{Kind: ActivityKindSearch, Text: "Searched the web for", Query: "slow  films", Note: "10 results"}); !reflect.DeepEqual(e.Activity[0], want) {
		t.Errorf("%+v", e.Activity)
	}
}

func TestASearchThatFails(t *testing.T) {
	for _, c := range []struct {
		status int
		body   string
	}{
		{502, ""},
		{200, `{"error":{"code":502,"message":"synthetic"}}`},
		{200, `{"choices":[{"message":{"content":""},"finish_reason":"error","error":{"code":502}}]}`},
	} {
		tried := 0
		s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
			var in providerInput
			_ = json.UnmarshalRead(r.Body, &in)
			switch last := in.Messages[len(in.Messages)-1]; {
			case in.Messages[0].Content == searchPolicy:
				tried++
				w.WriteHeader(c.status)
				io.WriteString(w, c.body)
			case last.Role == "user":
				sendTool(w, "1", "web_search", `{"query":"films"}`)
			default:
				sendChunks(w, last.Content)
			}
		})
		routed(s)
		if _, e := runEvents(t, mux, snapshot("fails", "one two")); e.Error != "" || !strings.Contains(e.Reply, "The search service didn't answer.") || tried != searchTries {
			t.Errorf("%d %s: tried %d times: %+v", c.status, c.body, tried, e)
		}
	}
}

func TestSearchIsThereWithOpenRouter(t *testing.T) {
	for _, c := range []struct {
		base, search string
		want         bool
	}{
		{"https://openrouter.ai/api/v1", "", true},
		{"https://openrouter.ai/api/v1", tools.NoSearch, false},
		{"https://api.example/v1", "", false},
		{"https://api.example/v1", "https://search.example/", true},
	} {
		p := newProvider(Settings{BaseURL: c.base})
		web := webOf(Settings{Web: tools.WebConfig{SearchURL: c.search}}, p.searches)
		if web.SearchEnabled() != c.want {
			t.Errorf("%s %q", c.base, c.search)
		}
	}
}

func TestSourcesAreChecked(t *testing.T) {
	// Folio opens no page in its own network, so both sites stay unread.
	const answer = `One [Site](http://127.0.0.1/a "are  Slow, and long") two [Site](http://127.0.0.1/a "are fast") ` +
		`three [Shut](http://127.0.0.2/ "whatever") four [note](Films/Slow%20ones.md#Best "Stalker is slow") [note](Films/Slow%20ones.md "Stalker is fast") [note](Films/Slow%20ones.md "is by Tarkovsky of course") [new](New.md "made now") [gone](Gone.md "x") [pdf](Films/A%20paper.pdf#page=2 "28.4 BLEU") [pdf](Films/A%20paper.pdf#page=1 "41.8") [scan](Films/Scan.pdf "41.8") [plain](http://127.0.0.1/a).`
	search := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"results":[{"title":"Ten films","url":"http://127.0.0.1/a","content":"They *are* slow and long."}]}`))
	}))
	defer search.Close()
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if last := in.Messages[len(in.Messages)-1]; last.Role == "user" {
			sendTool(w, "1", "web_search", `{"query":"films"}`)
		} else if last.ToolCallID == "1" {
			sendTool(w, "2", "create_note", `{"path":"New.md","text":"This was made now."}`)
		} else {
			sendChunks(w, answer)
		}
	})
	s.web = tools.NewWebAccess(tools.WebConfig{SearchURL: search.URL})
	s.pdfs = pdftest.Reader()
	addAsset(t, store, "paper", "Films/A paper.pdf", pdftest.File("", "One", "We reach 28.4 BLEU."))
	addAsset(t, store, "scan", "Films/Scan.pdf", pdftest.File("", "One", ""))
	addNotes(t, store, map[string]string{"Films/Slow ones.md": "# Best\n**Stalker** is slow. It is by [[Films/Tarkovsky|Tarkovsky]] of course."})
	if _, err := s.db.Exec(`INSERT INTO ai_icons VALUES ('127.0.0.1',?,?),('127.0.0.2',x'',?)`, "\x89PNG\x0D\x0A\x1A\x0A", time.Now().UnixMilli(), time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	_, e := runEvents(t, mux, snapshot("cite", "one two"))
	// The answer stays on the screen, unlike the text before another step.
	raw := string(call(t, mux, "GET", "/api/ai/runs/cite/events", nil, 200))
	if !strings.Contains(raw, `{"progress":"Checking the sources…","answered":true}`) || strings.Count(raw, `"answered"`) != 1 {
		t.Error(raw)
	}
	want := []Source{
		{"http://127.0.0.1/a", "are  Slow, and long", SourceCheckFound, "Ten films", 0, 0, true},
		{"http://127.0.0.1/a", "are fast", SourceCheckUnread, "Ten films", 0, 0, true},
		{"http://127.0.0.2/", "whatever", SourceCheckUnread, "", 0, 0, false},
		{"Films/Slow%20ones.md#Best", "Stalker is slow", SourceCheckFound, "Films/Slow ones", 0, 2, false},
		{"Films/Slow%20ones.md", "Stalker is fast", SourceCheckMissing, "Films/Slow ones", 0, 0, false},
		{"Films/Slow%20ones.md", "is by Tarkovsky of course", SourceCheckFound, "Films/Slow ones", 0, 2, false},
		{"New.md", "made now", SourceCheckFound, "New", 0, 1, false},
		{"Gone.md", "x", SourceCheckUnread, "", 0, 0, false},
		{"Films/A%20paper.pdf#page=2", "28.4 BLEU", SourceCheckFound, "Films/A paper.pdf", 2, 0, false},
		{"Films/A%20paper.pdf#page=1", "41.8", SourceCheckMissing, "Films/A paper.pdf", 0, 0, false},
		{"Films/Scan.pdf", "41.8", SourceCheckUnread, "Films/Scan.pdf", 0, 0, false},
	}
	if !reflect.DeepEqual(e.Sources, want) {
		t.Errorf("%+v", e.Sources)
	}
	restarted(t, s, store)
	if got := messagesOf(t, mux)[1].Sources; !reflect.DeepEqual(got, want) {
		t.Errorf("%+v", got)
	}
	if icon := call(t, mux, "GET", "/api/ai/icons/127.0.0.1", nil, 200); !strings.HasPrefix(string(icon), "\x89PNG") {
		t.Errorf("%q", icon)
	}
	call(t, mux, "GET", "/api/ai/icons/127.0.0.2", nil, 404)
}

// Some models write the title as in JSON, which is no link.
func TestSourcesWithBackslashes(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		sendChunks(w, `Calm [note](Films/Slow.md \"Stalker is `, `slow\").`)
	})
	addNotes(t, store, map[string]string{"Films/Slow.md": "Stalker is slow."})
	_, e := runEvents(t, mux, snapshot("cite", "one two"))
	if e.Reply != `Calm [note](Films/Slow.md "Stalker is slow").` || len(e.Sources) != 1 || e.Sources[0].Check != SourceCheckFound {
		t.Errorf("%+v", e)
	}
	if saved := messagesOf(t, mux)[1]; saved.Text != e.Reply || len(saved.Sources) != 1 {
		t.Errorf("%+v", saved)
	}
}

// Some sites fail at once, while others are still to be asked.
func TestIconsOfManySites(t *testing.T) {
	s, _, _ := fixture(t, nil)
	var list []Source
	for i := range 60 {
		list = append(list, Source{URL: fmt.Sprintf("https://site%d.example:8443/", i)})
	}
	s.hangIcons(t.Context(), tools.NewWebAccess(tools.WebConfig{}), list)
	var again int
	if err := s.db.QueryRow(`SELECT count(*) FROM ai_icons WHERE at<?`, time.Now().Add(25*time.Hour-iconAge).UnixMilli()).Scan(&again); err != nil || again != len(list) {
		t.Error("they are not asked again tomorrow", again, err)
	}
}

// A message can point at another chat, which can still be at work.
func TestAMessagePointsAtAnotherChat(t *testing.T) {
	about := map[string]string{}
	var read []string
	began, goOn := make(chan bool), make(chan bool)
	_, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		if last.Role == "user" {
			var sent struct {
				AboutChats string `json:"aboutChats"`
			}
			if err := json.Unmarshal([]byte(last.Content), &sent); err != nil {
				t.Error(err)
			}
			about[in.Instruction] = sent.AboutChats
		}
		switch {
		case in.Instruction == "Slow films?":
			sendChunks(w, "Stalker.")
		case in.Instruction == "More?":
			close(began)
			<-goOn
			sendChunks(w, "Mirror.")
		case last.Role == "user":
			sendMany(w, "search_chats", `{"chat":"films"}`, `{"chat":"/n/some-note#chat-films"}`, `{"chat":"/chat/gone"}`)
		default:
			for _, m := range in.Messages[len(in.Messages)-3:] {
				read = append(read, m.Content)
			}
			sendChunks(w, "Stalker so far.")
		}
	})
	runEvents(t, mux, inOwnChat("a", "films", "Slow films?"))
	done := make(chan bool)
	go func() {
		defer close(done)
		runEvents(t, mux, inOwnChat("b", "films", "More?"))
	}()
	<-began
	pointing := "Go on from @[Slow films?](/chat/films)"
	_, e := runEvents(t, mux, inOwnChat("c", "now", pointing))
	close(goOn)
	<-done
	if about[pointing] != aboutChatLinks || about["Slow films?"] != "" {
		t.Errorf("%q", about)
	}
	if len(read) != 3 {
		t.Fatalf("%q %+v", read, e)
	}
	for _, want := range []string{"Stalker.", "More?", "still working", `"title":"Name of Slow films?"`} {
		if !strings.Contains(read[0], want) {
			t.Errorf("%q is missing in %s", want, read[0])
		}
	}
	if read[1] != read[0] || !strings.Contains(read[2], "not_found") {
		t.Error(read[1], read[2])
	}
	if want := (Activity{Kind: ActivityKindRead, Text: "Read a chat", Note: "Name of Slow films?"}); len(e.Activity) != 1 || !reflect.DeepEqual(e.Activity[0], want) {
		t.Errorf("%+v", e.Activity)
	}
}

func TestTheAssistantLooksUpOldChats(t *testing.T) {
	var results []string
	_, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		switch {
		case in.Instruction != "What did we say about Stalker?":
			sendChunks(w, "It lasts "+strings.Repeat("very ", 4000)+"long.")
		case last.Role == "user":
			sendMany(w, "search_chats", `{"query":"stalker LASTS"}`, `{"chat":"films"}`, `{"chat":"films","offset":16384}`, `{"chat":"nothing"}`, `{}`)
		default:
			for _, m := range in.Messages[len(in.Messages)-5:] {
				results = append(results, m.Content)
			}
			sendChunks(w, "That it is long.")
		}
	})
	runEvents(t, mux, inOwnChat("a", "films", "How long is Stalker? It lasts."))
	runEvents(t, mux, inOwnChat("b", "other", "Something else"))
	call(t, mux, "PUT", "/api/ai/chats/films", ChatTitle{"Slow films"}, 204)
	_, e := runEvents(t, mux, inOwnChat("c", "now", "What did we say about Stalker?"))
	if len(results) != 5 {
		t.Fatalf("%+v", e)
	}
	today := time.Now().Format(time.DateOnly)
	if want := `{"chats":[{"date":"` + today + `","excerpt":"How long is Stalker? It lasts.","id":"films","title":"Slow films"}]}`; results[0] != want {
		t.Error(results[0])
	}
	if !strings.Contains(results[1], `## Owner, `+today) || !strings.Contains(results[1], `"nextOffset":16384`) || !strings.HasSuffix(results[2], `long.","title":"Slow films"}`) {
		t.Error(results[1][:200], results[2])
	}
	if !strings.Contains(results[3], "not_found") || strings.Contains(results[4], `"now"`) || !strings.Contains(results[4], `"other"`) {
		t.Error(results[3], results[4])
	}
	want := []Activity{
		{Kind: ActivityKindSearch, Text: "Searched the chats for", Query: "stalker LASTS", Note: "1 result"},
		{Kind: ActivityKindRead, Text: "Read a chat", Note: "Slow films"},
		{Kind: ActivityKindRead, Text: "Looked at the latest chats"},
	}
	if !reflect.DeepEqual(e.Activity, want) {
		t.Errorf("%+v", e.Activity)
	}
}

func TestSourcesVerifiedAcrossDocumentFormats(t *testing.T) {
	const answer = `Results: ` +
		`[grant](Papers/Grant.docx "We achieve 94.2% recall on the benchmark suite") ` +
		`[grant-fn](Papers/Grant.docx "Evaluated across five independent folds") ` +
		`[grant-bad](Papers/Grant.docx "We achieve 12.0% recall") ` +
		`[sheet](Data/Lab.xlsx "Catalyst-A 18.5 2026-01-01") ` +
		`[sheet-formula](Data/Lab.xlsx "42.5 (=SUM('Lab Data'!B2:B3))") ` +
		`[slides](Talks/Deck.pptx "Speaker notes:\nMention the dilution refrigerator baseline") ` +
		`[book](Books/StatMech.epub "Monte Carlo 0.03%") ` +
		`[nb](Code/Analysis.ipynb "Peak frequency: 440.0") ` +
		`[bib](Refs/papers.bib "Fast Attention Mechanics") ` +
		`[subs](Films/Movie.srt "forged in the crucible of The Games").`
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		if last.Role == "user" {
			// Also write a note with both a verified DOCX quote and an unproven one to test proofs.go.
			sendTool(w, "1", "create_note", `{"path":"Summary.md","text":"Valid [grant](Papers/Grant.docx \"Evaluated across five independent folds\") and bogus [grant](Papers/Grant.docx \"completely fabricated claim here\")."}`)
			return
		}
		sendChunks(w, answer)
	})
	addAsset(t, store, "docx", "Papers/Grant.docx", doctest.DOCX("Neural Grant Draft"))
	addAsset(t, store, "xlsx", "Data/Lab.xlsx", doctest.XLSX("Catalyst Study"))
	addAsset(t, store, "pptx", "Talks/Deck.pptx", doctest.PPTX("Acoustics Talk"))
	addAsset(t, store, "epub", "Books/StatMech.epub", doctest.EPUB("Statistical Mechanics"))
	addAsset(t, store, "ipynb", "Code/Analysis.ipynb", doctest.IPYNB("FFT Notebook"))
	addAsset(t, store, "bib", "Refs/papers.bib", []byte("@article{a, title={Fast Attention Mechanics}}\n"))
	addAsset(t, store, "srt", "Films/Movie.srt", []byte("1\n00:22:47,000 --> 00:22:53,000\nforged in the crucible\nof The Games\n"))

	_, e := runEvents(t, mux, snapshot("cite-docs", "one two"))
	if e.Error != "" {
		t.Fatal(e.Error)
	}
	want := []Source{
		{"Papers/Grant.docx", "We achieve 94.2% recall on the benchmark suite", SourceCheckFound, "Papers/Grant.docx", 0, 0, false},
		{"Papers/Grant.docx", "Evaluated across five independent folds", SourceCheckFound, "Papers/Grant.docx", 0, 0, false},
		{"Papers/Grant.docx", "We achieve 12.0% recall", SourceCheckMissing, "Papers/Grant.docx", 0, 0, false},
		{"Data/Lab.xlsx", "Catalyst-A 18.5 2026-01-01", SourceCheckFound, "Data/Lab.xlsx", 0, 0, false},
		{"Data/Lab.xlsx", "42.5 (=SUM('Lab Data'!B2:B3))", SourceCheckFound, "Data/Lab.xlsx", 0, 0, false},
		{"Talks/Deck.pptx", `Speaker notes:\nMention the dilution refrigerator baseline`, SourceCheckFound, "Talks/Deck.pptx", 0, 0, false},
		{"Books/StatMech.epub", "Monte Carlo 0.03%", SourceCheckFound, "Books/StatMech.epub", 0, 0, false},
		{"Code/Analysis.ipynb", "Peak frequency: 440.0", SourceCheckFound, "Code/Analysis.ipynb", 0, 0, false},
		{"Refs/papers.bib", "Fast Attention Mechanics", SourceCheckFound, "Refs/papers.bib", 0, 1, false},
		{"Films/Movie.srt", "forged in the crucible of The Games", SourceCheckFound, "Films/Movie.srt", 0, 3, false},
	}
	if !reflect.DeepEqual(e.Sources, want) {
		t.Errorf("sources mismatch:\ngot  %+v\nwant %+v", e.Sources, want)
	}
	// proofs.go must keep the verified DOCX quote in Summary.md and strip the fabricated one.
	if len(e.Actions) != 1 || e.Actions[0].Text == nil {
		t.Fatalf("expected 1 create action with text, got %+v", e.Actions)
	}
	created := *e.Actions[0].Text
	if !strings.Contains(created, `"Evaluated across five independent folds"`) {
		t.Errorf("proofs dropped verified DOCX quote: %s", created)
	}
	if strings.Contains(created, "completely fabricated claim here") {
		t.Errorf("proofs kept unproven DOCX quote: %s", created)
	}
}
