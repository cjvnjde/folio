package ai

import (
	"encoding/json/v2"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"unicode/utf8"

	"folio/internal/textpos"
)

func TestHalfMillionLineSnapshot(t *testing.T) {
	const first = "\U0001f680 tag.7\r\n"
	const last = "tag.7\r\n"
	text := first + strings.Repeat("tag-7\r\n", 499998) + last
	var calls atomic.Int32
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Lines != 500000 || in.Bytes != len(text) || in.Editable != nil || strings.Contains(in.Messages[1].Content, "tag-7") {
			t.Error("large unsynced snapshot was miscounted or sent wholesale")
		}
		switch calls.Add(1) {
		case 1:
			var search, read bool
			for _, tool := range in.Tools {
				search = search || tool.Function.Name == "search_page"
				read = read || tool.Function.Name == "read_page"
			}
			if !search || !read {
				t.Error("model cannot locate text in the snapshot")
			}
			sendTool(w, "find", "search_page", `{"query":"tag.7"}`)
		case 2:
			var result searchResult
			if json.Unmarshal([]byte(in.Messages[len(in.Messages)-1].Content), &result) != nil || len(result.Matches) != 2 ||
				result.Matches[0] != (lineMatch{Line: 1, ByteOffset: 5, Snippet: "\U0001f680 tag.7"}) || result.Matches[1].Line != 500000 {
				t.Error("literal matching lost the distant duplicate or treated the dot as a regex")
			}
			sendTool(w, "tail", "read_page", `{"startLine":500000}`)
		case 3:
			var result pageResult
			if json.Unmarshal([]byte(in.Messages[len(in.Messages)-1].Content), &result) != nil || result.Editable == nil || result.Editable.Text != last || result.Editable.ID != "part-1" {
				t.Error("wrong final line or lost raw CRLF")
			}
			sendTool(w, "head", "read_page", `{"startLine":1,"endLine":1}`)
		case 4:
			sendTool(w, "edit", "apply_edits", `{"reply":"Updated both tags","edits":[
				{"regionId":"part-1","expected":"tag.7","replacement":"final"},
				{"regionId":"part-2","expected":"tag.7","replacement":"initial"}]}`)
		default:
			t.Error("unexpected full-page edit pass")
		}
	})
	s.maxCalls = 4
	q := snapshot("many-lines", text)
	q.Prompt = "Rename the first and last tags"
	const tail = 10 + 7*499998 // UTF-16 units, counting the initial astral character as two
	if delta, e := runEvents(t, mux, q); delta != "" || e.Error != "" || len(e.Edits) != 2 ||
		e.Edits[0] != (ProposedEdit{From: 3, To: 8, Expected: "tag.7", Replacement: "initial"}) ||
		e.Edits[1] != (ProposedEdit{From: tail, To: tail + 5, Expected: "tag.7", Replacement: "final"}) {
		t.Fatalf("wrong atomic edits: %+v", e)
	}
}

func TestSnapshotSelectionPaging(t *testing.T) {
	s, _, _ := fixture(t, func(http.ResponseWriter, *http.Request, providerInput) { t.Error("unexpected provider request") })
	const outside = "tag-1\U0001f680\n"
	quote := "Tag-2\r\n" + strings.Repeat("\U0001f680", 8200) + "\r\ntag-3"
	q := snapshot("selection", outside+quote+"\ntag-4")
	const from = 8
	q.Selection = &Selection{From: from, To: from + textpos.Units(quote), Quote: quote}
	w, err := s.prepare(q)
	if err != nil {
		t.Fatal(err)
	}
	result, err := w.searchPage(`{"query":"(?i)^tag-[0-9]$","regex":true,"limit":1}`)
	if err != nil || len(result.Matches) != 1 || result.Matches[0].Snippet != "Tag-2" || result.Next == nil {
		t.Fatalf("first regex page: %+v %v", result, err)
	}
	next, _ := json.Marshal(result.Next)
	result, err = w.searchPage(string(next))
	if err != nil || len(result.Matches) != 1 || result.Matches[0].Line != 3 || result.Matches[0].Snippet != "tag-3" || result.Next != nil {
		t.Fatalf("regex search escaped the selection or failed to resume: %+v %v", result, err)
	}
	args := `{"startLine":1}`
	at, pos := 0, from
	for {
		page, err := w.readPage(args)
		if err != nil {
			t.Fatal(err)
		}
		r := page.Editable
		if len(r.Text) == 0 || len(r.Text) > 8192 || !utf8.ValidString(r.Text) || !strings.HasPrefix(quote[at:], r.Text) || r.from != pos {
			t.Fatalf("read lost its place at byte %d, UTF-16 offset %d", at, pos)
		}
		at += len(r.Text)
		pos += textpos.Units(r.Text)
		if page.Next == nil {
			break
		}
		next, _ = json.Marshal(page.Next)
		args = string(next)
	}
	if at != len(quote) || pos != q.Selection.To {
		t.Fatal("read did not cover the complete selection")
	}
	if _, err := w.readPage(`{"startLine":4}`); !correctable(err) {
		t.Fatal("allowed a read beyond the selection")
	}
}

func TestSnapshotToolBounds(t *testing.T) {
	w := work{in: input{Lines: 2}, scope: "\U0001f680\r\nlast", regions: make(map[string]*region)}
	for _, raw := range []string{`{}`, `{"query":"[","regex":true}`, `{"query":"x","path":"other"}`, `{"query":"x","limit":21}`, `{"query":"x","startLine":0}`, `{"query":"` + strings.Repeat("a", 257) + `"}`} {
		if _, err := w.searchPage(raw); !correctable(err) {
			t.Errorf("accepted search %s", raw)
		}
	}
	for _, raw := range []string{`{}`, `{"startLine":2,"endLine":1}`, `{"startLine":1,"endLine":3}`, `{"startLine":1,"byteOffset":2}`, `{"startLine":1,"byteOffset":5}`, `{"startLine":1,"byteOffset":6}`, `{"startLine":2,"byteOffset":9223372036854775807}`, `{"startLine":1,"file":"other"}`} {
		if _, err := w.readPage(raw); !correctable(err) {
			t.Errorf("accepted range %s", raw)
		}
	}
	for _, raw := range []string{`{"startLine":1}`, `{"startLine":2}`} {
		if _, err := w.readPage(raw); err != nil {
			t.Fatal(err)
		}
	}
	_, edits, err := validate(w.regions, `{"reply":"bad","edits":[{"regionId":"part-1","expected":"last","replacement":"a"},{"regionId":"part-2","expected":"ast","replacement":"b"}]}`)
	if err != errPatch || len(edits) != 0 {
		t.Fatalf("overlap through separate reads was applied: %+v %v", edits, err)
	}
}

func TestSnapshotToolExhaustion(t *testing.T) {
	// Cheap empty searches can fit many parallel calls into a single provider
	// reply. Bound the number of scans independently of the history byte limit.
	w := work{in: input{Lines: 1}, scope: "a\n"}
	var search toolCall
	search.Function.Name, search.Function.Arguments = "search_page", `{"query":"^$","regex":true}`
	for range 32 {
		result, err := w.lookup(t.Context(), search)
		if err != nil || len(result.(*searchResult).Matches) != 0 {
			t.Fatalf("search reported a phantom line after the final newline: %+v %v", result, err)
		}
	}
	if _, err := w.lookup(t.Context(), search); err != errCalls {
		t.Fatal("allowed an unbounded number of snapshot scans")
	}
	var calls atomic.Int32
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		calls.Add(1)
		sendTool(w, "range", "read_page", `{"startLine":1}`)
	})
	q := snapshot("bounded-reads", strings.Repeat("a", 50000))
	s.maxCalls = 2
	if _, e := runEvents(t, mux, q); e.Error != errCalls.Error() || len(e.Edits) != 0 || calls.Load() != 2 {
		t.Fatalf("did not stop at provider budget: %+v", e)
	}
	calls.Store(0)
	s.maxCalls, q.ID = 20, "bounded-history"
	if _, e := runEvents(t, mux, q); e.Error != errCalls.Error() || len(e.Edits) != 0 || calls.Load() != 8 {
		t.Fatalf("did not stop at tool context budget: %d calls, %+v", calls.Load(), e)
	}
}

func TestWholeSnapshotEdit(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Model != "other-model" || in.ReasoningEffort == nil || *in.ReasoningEffort != "high" {
			t.Error("lost model settings")
		}
		if in.Editable == nil || !strings.HasPrefix(in.Editable.Text, "# First") || !strings.Contains(in.Editable.Text, "# Last") {
			t.Error("small note split or excerpted")
		}
		sendTool(w, "edit", "apply_edits", `{"reply":"Renamed last section","edits":[{"regionId":"part-1","expected":"Last","replacement":"End"}]}`)
	})
	prefix := "# First\n" + strings.Repeat("\U0001f680", 1520) + "\n# "
	q := snapshot("parts", prefix+"Last\n"+strings.Repeat("b", 100))
	q.Model, q.ReasoningEffort = "other-model", "high"
	q.Prompt = "Rename Last to End"
	if delta, e := runEvents(t, mux, q); delta != "" || e.Error != "" || len(e.Edits) != 1 || e.Edits[0] != (ProposedEdit{From: 3051, To: 3055, Expected: "Last", Replacement: "End"}) {
		t.Fatalf("bad checked whole-note edit: %q %+v", delta, e)
	}
}
