package ai

import (
	"encoding/json/v2"
	"net/http"
	"strings"
	"testing"

	"folio/internal/offset"
)

func TestHalfMillionLineSnapshot(t *testing.T) {
	const first, last = "\U0001f680 tag.7\r\n", "tag.7\r\n"
	const tail = 10 + 7*499998 // UTF-16 units, counting the initial astral character as two
	text := first + strings.Repeat("tag-7\r\n", 499998) + last
	calls := 0
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Editable == nil || in.Editable.Text != nil || in.Editable.Lines != 500000 || in.Editable.To != offset.UTF16(text) || strings.Contains(in.Messages[1].Content, "tag-7") {
			t.Error("large unsynced snapshot was miscounted or sent wholesale")
		}
		result := in.Messages[len(in.Messages)-1].Content
		switch calls++; calls {
		case 1:
			sendTool(w, "find", "grep", `{"path":"/n/main","pattern":"tag.7","flags":"-F"}`)
		case 2:
			var found struct {
				Files []struct {
					Matches []struct {
						From int
						Text string
					}
				}
			}
			if json.Unmarshal([]byte(result), &found, json.MatchCaseInsensitiveNames(true)) != nil || len(found.Files) != 1 || len(found.Files[0].Matches) != 2 || found.Files[0].Matches[0].From != 3 || found.Files[0].Matches[1].Text != "500000:tag.7" || found.Files[0].Matches[1].From != tail {
				t.Errorf("literal matching lost the distant duplicate or treated the dot as a regex: %.300s", result)
			}
			sendTool(w, "tail", "read", `{"id":"/n/main","from":3500000}`)
		case 3:
			sendTool(w, "edit", "patch_note", `{"id":"/n/main","edits":[
				{"expectedText":"tag.7","from":3499996,"replacement":"final"},
				{"expectedText":"tag.7","from":0,"replacement":"initial"}],"finalReply":"Updated both tags"}`)
		}
	})
	q := snapshot("many-lines", text)
	q.Prompt = "Rename the first and last tags"
	if delta, e := runEvents(t, mux, q); delta != "" || e.Error != "" || len(e.Edits) != 2 ||
		e.Edits[0] != (ProposedEdit{From: 3, To: 8, Expected: "tag.7", Replacement: "initial"}) ||
		e.Edits[1] != (ProposedEdit{From: tail, To: tail + 5, Expected: "tag.7", Replacement: "final"}) {
		t.Fatalf("wrong atomic edits: %+v", e)
	}
}

func TestReadingALongSelection(t *testing.T) {
	s, _, _ := fixture(t, nil)
	const outside = "tag-1\U0001f680\n"
	quote := "Tag-2\r\n" + strings.Repeat("\U0001f680", 20000) + "\r\ntag-3"
	q := snapshot("selection", outside+quote+"\ntag-4")
	q.Selection = &Selection{From: 8, To: 8 + offset.UTF16(quote), Quote: quote}
	w := prepared(t, s, q)
	if e := w.in.Editable; e.Text != nil || e.From != 8 || e.To != q.Selection.To || e.Lines != 3 {
		t.Fatalf("%+v", e)
	}
	from, whole := w.in.Editable.From, ""
	for from < q.Selection.To {
		args, _ := json.Marshal(map[string]any{"id": "Main.md", "from": from, "to": q.Selection.To})
		var part struct {
			Text     string `json:"text"`
			NextFrom int    `json:"nextFrom"`
		}
		if err := json.Unmarshal([]byte(use(t, w, "read", string(args))), &part); err != nil || part.Text == "" || len(part.Text) > readBytes {
			t.Fatalf("%d bytes from %d: %v", len(part.Text), from, err)
		}
		whole += part.Text
		if from = part.NextFrom; from == 0 {
			break
		}
	}
	if whole != quote {
		t.Fatal("read did not cover the complete selection")
	}
}

func TestWholeSnapshotEdit(t *testing.T) {
	_, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Model != "other-model" || in.ReasoningEffort == nil || *in.ReasoningEffort != "high" {
			t.Error("lost model settings")
		}
		if in.Editable == nil || !in.Editable.Anchored || !strings.HasPrefix(plainPart(t, in.Editable), "# First") || !strings.Contains(plainPart(t, in.Editable), "# Last") {
			t.Error("small note split or excerpted")
		}
		sendTool(w, "edit", "patch_note", `{"id":"Main.md","edits":[{"expectedText":"Last","replacement":"End"}],"finalReply":"Renamed last section"}`)
	})
	prefix := "# First\n" + strings.Repeat("\U0001f680", 1520) + "\n# "
	q := snapshot("parts", prefix+"Last\n"+strings.Repeat("b", 100))
	q.Model, q.ReasoningEffort = "other-model", "high"
	q.Prompt = "Rename Last to End"
	if delta, e := runEvents(t, mux, q); delta != "" || e.Error != "" || len(e.Edits) != 1 || e.Edits[0] != (ProposedEdit{From: 3051, To: 3055, Expected: "Last", Replacement: "End"}) {
		t.Fatalf("bad checked whole-note edit: %q %+v", delta, e)
	}
}

// A note of the size that goes along as a whole takes one call to read.
func TestReadingANoteInOneCall(t *testing.T) {
	s, store, _ := fixture(t, nil)
	text := strings.Repeat("A line of a note.\n", wholeScopeBytes/18)
	addNotes(t, store, map[string]string{"Long.md": text, "Longer.md": text + text})
	w := prepared(t, s, snapshot("long", "one two"))
	if got := use(t, w, "read", `{"id":"Long.md"}`); strings.Contains(got, "nextFrom") || !strings.Contains(got, `"hash":"`+shortHash(hashOf(text))+`"`) {
		t.Errorf("%.200s", got)
	}
	if got := use(t, w, "read", `{"id":"Longer.md"}`); !strings.Contains(got, "nextFrom") {
		t.Errorf("%.200s", got)
	}
}
