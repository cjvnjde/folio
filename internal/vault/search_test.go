package vault

import (
	"context"
	"testing"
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
