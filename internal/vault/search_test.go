package vault

import (
	"context"
	"encoding/json/v2"
	"os"
	"strings"
	"testing"

	"folio/internal/offset"
)

func TestSearchRanksExactBeforeTyposWithSourceOffsets(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "typo", "a.md", "𐐀\r\ninstalation")
	create(t, s, "exact", "sub/z.md", "Installation")
	create(t, s, "other", "ignore.md", "unrelated")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if hits := s.SearchContext(ctx, "installation", ""); len(hits) != 0 {
		t.Fatal("canceled search returned results")
	}
	for _, query := range []string{"installation", "instxllation"} {
		hits := s.SearchContext(t.Context(), query, "")
		if len(hits) != 2 || hits[0].ID != "exact" || hits[1].ID != "typo" || hits[1].From != 4 {
			t.Fatalf("%q: %+v", query, hits)
		}
	}
	if hits := s.SearchContext(t.Context(), "installaton", "sub"); len(hits) != 1 || hits[0].ID != "exact" {
		t.Fatalf("scope lost: %+v", hits)
	}
	if hits := s.SearchContext(t.Context(), "xyz", ""); len(hits) != 0 {
		t.Fatalf("short query matched unrelated text: %+v", hits)
	}
}

// web/src/sync/wordSearch.test.ts checks the same file. The browser has to find
// offline what the server finds.
func TestWordSearchOfTheBrowser(t *testing.T) {
	data, err := os.ReadFile("../../web/src/sync/wordSearch.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Query, Name, Text, Excerpt string
		Rank                       *int
		From                       int
	}
	if err := json.Unmarshal(data, &cases, json.MatchCaseInsensitiveNames(true)); err != nil || len(cases) == 0 {
		t.Fatal(err)
	}
	for _, tc := range cases {
		q := compileWords(tc.Query)
		if q == nil {
			if tc.Rank != nil {
				t.Errorf("%q can't be looked for", tc.Query)
			}
			continue
		}
		rank, from, to, ok := q.match(tc.Name, tc.Text, newSearchable(tc.Text))
		if tc.Excerpt != "" {
			if got := around(tc.Text, from, to); got != tc.Excerpt {
				t.Errorf("%q in %q shows %q", tc.Query, tc.Text, got)
			}
		}
		if from >= 0 {
			from = offset.UTF16(tc.Text[:from])
		}
		if ok != (tc.Rank != nil) || ok && (rank != *tc.Rank || from != tc.From) {
			t.Errorf("%q in %q and %q: %v, rank %d from %d", tc.Query, tc.Name, tc.Text, ok, rank, from)
		}
	}
}

func TestSearchFindsAllWordsInAnyOrder(t *testing.T) {
	s := testStore(t, t.TempDir())
	far := strings.Repeat("Stir it for a while. ", 20)
	create(t, s, "apart", "Dinner.md", "A lemon. "+far+"The risotto with lemon. "+far)
	create(t, s, "titled", "Lemon risotto.md", "Risotto needs time.")
	create(t, s, "phrase", "Shopping.md", "For the risotto lemon and rice")
	create(t, s, "typo", "A.md", "Lemmon in a risoto")
	create(t, s, "one", "B.md", "Only a lemon")
	var ids []string
	hits := s.SearchContext(t.Context(), "risotto lemon", "")
	for _, h := range hits {
		ids = append(ids, h.ID)
	}
	if got := strings.Join(ids, " "); got != "phrase apart titled typo" {
		t.Fatal(got)
	}
	if want := "The risotto with lemon."; !strings.Contains(hits[1].Excerpt, want) {
		t.Fatalf("%q without %q", hits[1].Excerpt, want)
	}
}
