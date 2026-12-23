package ai

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"strings"
	"testing"
)

func TestSearchVaultListsTheBestMatchFirst(t *testing.T) {
	s, store, _ := fixture(t, nil)
	notes := map[string]string{"Zoo.md": "The budget is final"}
	for i := range 22 {
		notes[fmt.Sprintf("Bird %02d.md", i)] = "Take the budgie outside"
	}
	addNotes(t, store, notes)
	w, err := s.prepare(snapshot("search", "one two"))
	if err != nil {
		t.Fatal(err)
	}
	w.ctx = t.Context()
	var found []string
	args := `{"query":"budget"}`
	for args != "" {
		var search toolCall
		search.Function.Name, search.Function.Arguments = "search_vault", args
		result, err := w.lookup(search)
		if err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(result)
		var page struct {
			Matches []struct{ Path, Kind, Excerpt string }
			Next    jsontext.Value
		}
		if err := json.Unmarshal(data, &page, json.MatchCaseInsensitiveNames(true)); err != nil {
			t.Fatal(err)
		}
		for _, m := range page.Matches {
			if m.Kind != "note" || !strings.Contains(m.Excerpt, "budg") {
				t.Errorf("missing kind or excerpt: %+v", m)
			}
			found = append(found, m.Path)
		}
		args = string(page.Next)
	}
	if len(found) != 23 || found[0] != "Zoo.md" {
		t.Fatalf("lost the ranking or a page: %v", found)
	}
}
