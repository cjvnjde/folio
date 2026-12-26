package ai

import (
	"net/http"
	"strings"
	"testing"
)

func TestReferencesFromMemory(t *testing.T) {
	const (
		asked = "10.1000/asked" // by the owner
		read  = "10.1000/read"  // in a note
		wrong = "10.1000/wrong"
		right = "10.1000/right"
	)
	var results []string
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		switch results = append(results, last.Content); len(results) {
		case 1:
			sendTool(w, "1", "read", `{"id":"Papers.md"}`)
		case 2:
			sendTool(w, "2", "create_note", `{"path":"Review.md","text":"https://doi.org/`+asked+` https://doi.org/`+strings.ToUpper(read)+` https://doi.org/`+wrong+`","finalReply":"Done."}`)
		case 3:
			// The same reference again: it was asked for already.
			sendTool(w, "3", "patch_note", `{"id":"Review.md","edits":[{"expectedText":"https://doi.org/`+wrong+`","replacement":"Wrong was `+wrong+`"}]}`)
		case 4:
			sendTool(w, "4", "patch_note", `{"id":"Review.md","edits":[{"expectedText":"Wrong was `+wrong+`","replacement":"https://doi.org/`+right+`"}],"finalReply":"Done."}`)
		default:
			sendChunks(w, "All references are checked.")
		}
	})
	addNotes(t, store, map[string]string{"Papers.md": "The paper https://doi.org/" + read + "/full is good."})
	_, done := runEvents(t, mux, func() RunRequest {
		q := snapshot("a", "one two")
		q.Prompt = "Review doi:" + asked
		return q
	}())
	if done.Error != "" || len(results) != 5 || done.Reply != "All references are checked." {
		t.Fatalf("%d calls, %+v", len(results), done)
	}
	for i, want := range []string{"", "", wrong, "", right} {
		_, list, asks := strings.Cut(results[i], `"unknownReferences":`)
		if asks != (want != "") || asks && !strings.Contains(list, `"references":["`+want+`"]`) {
			t.Errorf("result %d: %s", i, results[i])
		}
	}
}

func TestAHelperReportsNoReferenceFromMemory(t *testing.T) {
	s, _, _ := fixture(t, nil)
	w := prepared(t, s, snapshot("a", "one two"))
	w.saw("https://doi.org/10.1000/Seen and https://arxiv.org/abs/2212.10496v1")
	report := "Lee https://doi.org/10.1000/seen, Kim https://doi.org/10.1000/Guess, arXiv:2212.10496, arXiv:2212.99999"
	want := "Lee https://doi.org/10.1000/seen, Kim https://doi.org/(number not known), arXiv:2212.10496, arXiv:(number not known)"
	if got := w.withoutMemory(report); got != want {
		t.Error(got)
	}
}
