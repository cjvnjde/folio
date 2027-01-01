package ai

import (
	"net/http"
	"strings"
	"testing"

	"folio/internal/links"
	"folio/internal/tools"
	"folio/internal/vault"
)

func TestTheWordsOfSourcesInNotesAreThere(t *testing.T) {
	const (
		right   = `[Slow ones](/Films/Slow%20ones.md "Stalker is a very slow film")`
		wrong   = `[Slow ones](/Films/Slow%20ones.md "Stalker is a very fast film")`
		better  = `[Slow ones](/Films/Slow%20ones.md "It lasts almost three long hours")`
		beside  = `[Slow ones](Slow%20ones.md "It lasts almost three long hours")`
		made    = `[Slow ones](/Films/Slow%20ones.md "Everybody really loves this old film")`
		closed  = `[Site](http://127.0.0.1/a "Nobody can open this old page")`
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
		"Films/Slow ones.md": "**Stalker** is a very slow film. It lasts almost three long hours.",
		"Films/Old.md":       "Words " + moved,
	})
	_, e := runEvents(t, mux, snapshot("cite", before+" one"))
	if e.Error != "" || len(results) != 4 {
		t.Fatalf("%d calls, %+v", len(results), e)
	}
	for i, want := range [][]string{nil, {"Stalker is a very fast film"}, nil, {"Everybody really loves this old film", "Nobody can open this old page"}} {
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

func TestDropUnprovenInvalidatesLeftPageAndInNotesUsesStaged(t *testing.T) {
	w := &work{
		RunRequest: RunRequest{DocumentID: "main", Text: "hello"},
		proofs:     proofs{dropped: map[string]bool{"main": true}},
	}
	if got := w.leftPage(); got != nil {
		t.Fatalf("expected leftPage to return nil after dropUnproven, got %q", *got)
	}
	// inNotes must respect staged.linkOnly instead of bypassing it via docs.
	_, store, _ := fixture(t, func(http.ResponseWriter, *http.Request, providerInput) {})
	const moved = `[Site](http://127.0.0.1/b "It was there last year")`
	addNotes(t, store, map[string]string{"Secret.md": moved})
	s := stage(store)
	s.linkOnly = map[string]bool{}
	entries, _ := s.Tree()
	for _, e := range entries {
		if e.Path == "Secret.md" {
			s.linkOnly[e.ID] = true
		}
	}
	w2 := &work{changes: changes{staged: s}}
	if w2.inNotes(t.Context(), links.Citation{Target: "http://127.0.0.1/b", Quote: "It was there last year"}) {
		t.Fatal("inNotes must not match a linkOnly note via w.docs")
	}
}

func TestTitlesOfTheOwnerStay(t *testing.T) {
	const (
		long  = "The best little shop in the whole town"
		quote = "Everybody really loves this old film"
	)
	for name, tc := range map[string]struct{ before, after, want string }{
		"another address":      {`[a](http://127.0.0.1/a "` + long + `")`, `[a](http://127.0.0.1/b "` + long + `")`, ""},
		"the same words again": {`[a](http://127.0.0.1/a "` + long + `")`, `[a](http://127.0.0.1/a "` + long + `") [b](http://127.0.0.1/b "` + long + `")`, long},
		"the name of a page":   {"one", `[a](http://127.0.0.1/a "Shop, 1950")`, ""},
		"a short quote":        {"one", `[a](http://127.0.0.1/a "frightening and violent")`, "frightening and violent"},
		"a quote":              {"one", `[a](http://127.0.0.1/a "` + quote + `")`, quote},
		"without spaces":       {"one", `[a](http://127.0.0.1/a "睡眠は記憶を助ける")`, "睡眠は記憶を助ける"},
	} {
		d := newDraft(vault.Document{Entry: vault.Entry{Kind: vault.KindNote, Revision: 1}, Text: tc.before})
		d.apply([]tools.Edit{tools.Difference(d.Text, tc.after)})
		var got []string
		for _, c := range addedSources(d) {
			got = append(got, c.Quote)
		}
		if strings.Join(got, "|") != tc.want {
			t.Errorf("%s: %q", name, got)
		}
	}
	// What an older version has is no work of the assistant.
	d := newDraft(vault.Document{Entry: vault.Entry{Kind: vault.KindNote, Revision: 2}, Text: "one"})
	d.restored = []string{`[a](http://127.0.0.1/a "` + quote + `")`}
	d.apply([]tools.Edit{tools.Difference("one", d.restored[0])})
	if got := addedSources(d); len(got) != 0 {
		t.Error(got)
	}
}

// Links with a number have one title together, at the end of the note or in its middle.
func TestLinksWithANumberLoseOneTitle(t *testing.T) {
	const title = ` "Everybody really loves this old film"`
	for _, rest := range []string{"", "\n\nThe owner wrote this paragraph, and it has to stay."} {
		_, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
			if len(in.Messages) > 3 {
				sendChunks(w, "Done.")
				return
			}
			text := strings.NewReplacer(`"`, `\"`, "\n", `\n`).Replace("Loved [a][1] and [b][1].\n\n[1]: http://127.0.0.1/x" + title + rest)
			sendTool(w, "1", "write_note", `{"id":"main","text":"`+text+`"}`)
		})
		_, e := runEvents(t, mux, snapshot("numbers", "one"+rest))
		if e.Error != "" {
			t.Fatalf("%+v", e)
		}
		if text := patched(t, "one"+rest, e.Edits); text != "Loved [a][1] and [b][1].\n\n[1]: http://127.0.0.1/x"+rest {
			t.Errorf("%q", text)
		}
	}
}

func TestASourceIsNotProvenByItself(t *testing.T) {
	const made = `[Site](http://127.0.0.1/a "Everybody really loves this old film")`
	for name, before := range map[string]string{
		"without the words":   "one",
		"with the words":      "Everybody really loves this old film, I think.",
		"with words anywhere": "This film is old. Really, everybody loves it.",
	} {
		t.Run(name, func(t *testing.T) {
			var results []string
			_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
				if results = append(results, in.Messages[len(in.Messages)-1].Content); len(results) == 1 {
					sendTool(w, "1", "patch_note", `{"id":"Other-md","edits":[{"expectedText":"END","replacement":"`+strings.ReplaceAll(made, `"`, `\"`)+`"}],"finalReply":"Done."}`)
					return
				}
				sendChunks(w, "Done.")
			})
			addNotes(t, store, map[string]string{"Other.md": before + "\n\nEND"})
			_, e := runEvents(t, mux, snapshot("proof", "one"))
			if len(results) < 2 || !strings.Contains(results[1], "wordsNotFound") {
				t.Errorf("the model was not told: %q", results)
			}
			if got := e.Actions[0].Edits[0].Replacement; got != "[Site](http://127.0.0.1/a)" {
				t.Errorf("the source that nobody found stays: %q", got)
			}
		})
	}
}

func TestASourceThatIsMovedKeepsItsWords(t *testing.T) {
	const moved = `[Site](http://127.0.0.1/a "Everybody really loves this old film")`
	quoted, round := strings.ReplaceAll(moved, `"`, `\"`), 0
	_, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, _ providerInput) {
		switch round++; round {
		case 1:
			sendTool(w, "1", "patch_note", `{"id":"Old-md","edits":[{"expectedText":"`+quoted+`","replacement":"See New."}]}`)
		case 2:
			sendTool(w, "2", "create_note", `{"path":"New.md","text":"`+quoted+`","finalReply":"Done."}`)
		default:
			sendChunks(w, "Done.")
		}
	})
	addNotes(t, store, map[string]string{"Old.md": "Words " + moved})
	_, e := runEvents(t, mux, snapshot("moved", "one"))
	if len(e.Actions) != 2 || e.Actions[1].Text == nil || *e.Actions[1].Text != moved {
		t.Errorf("%+v", e.Actions)
	}
}
