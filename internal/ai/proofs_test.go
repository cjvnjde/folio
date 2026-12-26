package ai

import (
	"net/http"
	"strings"
	"testing"
)

func TestTheWordsOfSourcesInNotesAreThere(t *testing.T) {
	const (
		right   = `[Slow ones](/Films/Slow%20ones.md "Stalker is very slow")`
		wrong   = `[Slow ones](/Films/Slow%20ones.md "Stalker is very fast")`
		better  = `[Slow ones](/Films/Slow%20ones.md "It lasts three hours")`
		beside  = `[Slow ones](Slow%20ones.md "It lasts three hours")`
		made    = `[Slow ones](/Films/Slow%20ones.md "Everybody loves this film")`
		closed  = `[Site](http://127.0.0.1/a "Nobody can open this")`
		moved   = `[Site](http://127.0.0.1/b "It was there last year")`
		before  = `[Site](http://127.0.0.1/c "The owner wrote this one")`
		dropped = `[Slow ones](/Films/Slow%20ones.md) and [Site](http://127.0.0.1/a).`
	)
	quoted := strings.NewReplacer(`"`, `\"`)
	var results []string
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch results = append(results, in.Messages[len(in.Messages)-1].Content); len(results) {
		case 1:
			sendTool(w, "1", "create_note", `{"path":"Films/New.md","text":"One `+quoted.Replace(right+" two "+wrong+" three "+beside+" four "+moved)+`","finalReply":"Done."}`)
		case 2:
			sendTool(w, "2", "patch_note", `{"id":"Films/New.md","edits":[{"expectedText":"`+quoted.Replace(wrong)+`","replacement":"`+quoted.Replace(better)+`"}]}`)
		case 3:
			// The page of the owner has a source that nobody finds any more.
			sendTool(w, "3", "write_note", `{"id":"main","text":"`+quoted.Replace(before+" and "+made+" and "+closed)+`.","finalReply":"Done."}`)
		default:
			// The model says that it is done, but corrected nothing.
			sendChunks(w, "Done.")
		}
	})
	addNotes(t, store, map[string]string{
		"Films/Slow ones.md": "**Stalker** is very slow. It lasts three hours.",
		"Films/Old.md":       "Words " + moved,
	})
	_, e := runEvents(t, mux, snapshot("cite", before+" one"))
	if e.Error != "" || len(results) != 4 {
		t.Fatalf("%d calls, %+v", len(results), e)
	}
	for i, want := range [][]string{nil, {"Stalker is very fast"}, nil, {"Everybody loves this film", "Nobody can open this"}} {
		_, list, asks := strings.Cut(results[i], `"wordsNotFound":`)
		if asks != (want != nil) || strings.Count(list, `"words":`) != len(want) {
			t.Errorf("result %d: %s", i, results[i])
		}
		for _, words := range want {
			if !strings.Contains(list, words) {
				t.Errorf("%q is not in %s", words, list)
			}
		}
	}
	if len(e.Actions) != 1 || *e.Actions[0].Text != "One "+right+" two "+better+" three "+beside+" four "+moved {
		t.Errorf("%+v", e.Actions)
	}
	if text := patched(t, before+" one", e.Edits); text != before+" and "+dropped {
		t.Error(text)
	}
}
