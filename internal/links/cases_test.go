package links

import (
	"encoding/json/v2"
	"maps"
	"os"
	"slices"
	"testing"
)

// web/src/sync/noteIndex.test.ts checks the same file: the tags of a note and
// its links to Old.md, with their UTF-16 offsets. The browser has to find
// offline what the server finds.
func TestTagsAndLinksOfTheBrowser(t *testing.T) {
	data, err := os.ReadFile("../../web/src/sync/noteIndex.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Text  string         `json:"text"`
		Tags  map[string]int `json:"tags"`
		Links []int          `json:"links"`
	}
	if err := json.Unmarshal(data, &cases); err != nil || len(cases) == 0 {
		t.Fatal(err)
	}
	index := NewIndex(map[string]string{"n": "n.md", "old": "Old.md"})
	for _, tc := range cases {
		tags := map[string]int{}
		for _, tag := range Read(tc.Text).Tags {
			tags[tag.Name] = tag.From
		}
		links := []int{}
		for _, link := range index.References(Read(tc.Text), "n.md") {
			if link.ID == "old" && !link.Tag {
				links = append(links, link.From)
			}
		}
		if !maps.Equal(tags, tc.Tags) || !slices.Equal(links, tc.Links) {
			t.Errorf("%q:\n got %v %v\nwant %v %v", tc.Text, tags, links, tc.Tags, tc.Links)
		}
	}
}

// web/src/sync/noteIndex.test.ts checks the same file: where the links of
// docs/Page.md lead. The browser has to open the file that the server moves.
func TestLinksOfTheBrowserInAnotherForm(t *testing.T) {
	data, err := os.ReadFile("../../web/src/sync/links.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name  string            `json:"name"`
		Files map[string]string `json:"files"`
		Text  string            `json:"text"`
		Links []string          `json:"links"`
	}
	if err := json.Unmarshal(data, &cases); err != nil || len(cases) == 0 {
		t.Fatal(err)
	}
	for _, tc := range cases {
		ids := []string{}
		for _, link := range references(tc.Text, "docs/Page.md", tc.Files) {
			ids = append(ids, link.ID)
		}
		if !slices.Equal(ids, tc.Links) {
			t.Errorf("%s: got %q, want %q", tc.Name, ids, tc.Links)
		}
	}
}
