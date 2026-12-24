package vault

import (
	"strings"
	"testing"
)

func TestFindLooksInTextsAndPathsAndKeepsTags(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "typo", "a.md", "a lakc #trip")
	create(t, s, "exact", "Trips/z.md", "The lake #trip")
	create(t, s, "name", "Trips/Lake.md", "Empty")
	create(t, s, "other", "Soup.md", "Boil it #food")
	for _, c := range []struct{ query, folder, tag, want string }{
		{"lake", "", "", "exact name typo"},
		{"trips lake", "", "", "exact name typo"},
		{"the trips lake", "", "", "exact"},
		{" LAKE ", "/Trips/", "", "exact name"},
		{"lake", "", "#Trip", "exact typo"},
		{"", "", "food", "other"},
		{"", "Trips", "trip", "exact"},
		{"", "Trips", "", "name exact"},
		{"nothing", "", "", ""},
	} {
		var ids []string
		for _, hit := range s.Find(t.Context(), c.query, c.folder, c.tag) {
			if strings.HasSuffix(hit.Path, ".md") {
				ids = append(ids, hit.ID)
			}
		}
		if got := strings.Join(ids, " "); got != c.want {
			t.Errorf("%+v: %s", c, got)
		}
	}
}
