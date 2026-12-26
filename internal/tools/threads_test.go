package tools

import (
	"fmt"
	"strings"
	"testing"

	"folio/internal/vault"
)

// oneNote is a vault with a single note.
type oneNote struct {
	Files
	doc vault.Document
}

func (f oneNote) Tree() ([]vault.Entry, int64)           { return []vault.Entry{f.doc.Entry}, 1 }
func (f oneNote) Lookup(id string) (vault.Entry, bool)   { return f.doc.Entry, id == f.doc.ID }
func (f oneNote) Read(id string) (vault.Document, error) { return f.doc, nil }

// The words of the first page of a list are no reason to leave out those of the next.
func TestEveryPageOfTheCommentsHasMessages(t *testing.T) {
	doc := vault.Document{Entry: vault.Entry{ID: "main", Path: "Main.md", Kind: vault.KindNote}, Text: "one"}
	for i := range pageSize + 2 {
		doc.Threads = append(doc.Threads, vault.Thread{ID: fmt.Sprint(i), To: 3, Quote: "one", Messages: []vault.Message{{Text: strings.Repeat("x", 100)}}})
	}
	c := &Call{Context: t.Context(), Files: oneNote{doc: doc}, Limits: Limits{Text: 1000, Brief: true}}
	for offset, want := range map[int]int{0: 10, pageSize: 2, pageSize + 1: 1, pageSize + 2: 0} {
		out, err := listThreads.Run(c, fmt.Appendf(nil, `{"id":"Main.md","offset":%d}`, offset))
		if err != nil {
			t.Fatal(err)
		}
		got := 0
		for _, d := range out["threads"].([]discussion) {
			if got += len(d.Messages); len(d.Messages)+d.Earlier != 1 {
				t.Errorf("from %d: a message is neither there nor counted: %+v", offset, d)
			}
		}
		if got != want {
			t.Errorf("from %d: %d messages, want %d", offset, got, want)
		}
	}
}

// Whoever takes a part for the whole passage replaces only that part.
func TestALongPassageOfACommentSaysThatItIsCut(t *testing.T) {
	quote := strings.Repeat("word ", 300)
	doc := vault.Document{Entry: vault.Entry{ID: "main", Path: "Main.md", Kind: vault.KindNote}, Text: quote}
	doc.Threads = []vault.Thread{{ID: "long", To: len(quote), Quote: quote}, {ID: "short", To: 4, Quote: "word"}}
	c := &Call{Context: t.Context(), Files: oneNote{doc: doc}, Limits: Limits{Text: 1000, Brief: true}}
	quotes := func(args string) (list []string) {
		out, err := listThreads.Run(c, []byte(args))
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range out["threads"].([]discussion) {
			list = append(list, d.Quote)
		}
		return list
	}
	if got := quotes(`{"id":"Main.md"}`); len(got[0]) > 600 || !strings.Contains(got[0], "too long to show") || got[1] != "word" {
		t.Errorf("%q", got)
	}
	if got := quotes(`{"id":"Main.md","threadId":"long"}`); got[0] != quote {
		t.Errorf("%q", got)
	}
}
