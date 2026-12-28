package links

import (
	"encoding/json/v2"
	"os"
	"slices"
	"testing"
)

// web/src/editor/folding/sections.test.ts checks the same file. What the assistant collapses
// has to be the section that the browser shows.
func TestSectionsOfTheBrowser(t *testing.T) {
	data, err := os.ReadFile("../../web/src/editor/folding/sections.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	type section struct {
		Key   string `json:"key"`
		Title string `json:"title"` // only of a block
		Open  bool   `json:"open"`
	}
	var cases []struct {
		Name     string    `json:"name"`
		Text     string    `json:"text"`
		Sections []section `json:"sections"`
	}
	if err := json.Unmarshal(data, &cases); err != nil || len(cases) == 0 {
		t.Fatal(err)
	}
	for _, tc := range cases {
		var got []section
		for _, s := range Sections(tc.Text) {
			one := section{Key: s.Key, Open: s.Open}
			if s.Level == 0 {
				one.Title = s.Title
			}
			got = append(got, one)
		}
		if !slices.Equal(got, tc.Sections) {
			t.Errorf("%s:\ngot  %+v\nwant %+v", tc.Name, got, tc.Sections)
		}
	}
}

func TestSectionsHaveTheirTitleAndPlace(t *testing.T) {
	const note = "---\ntags: [a]\n---\n## 🙂 **One** ##\r\n\r\n<details>\r\n<summary><b>Two</b></summary>\r\n\r\nThree\r\nfour\r\n---\r\n\r\ntext\r\n\r\n</details>\r\n"
	var got []Section
	for _, s := range Sections(note) {
		s.Key = ""
		got = append(got, s)
	}
	want := []Section{
		{Title: "🙂 **One**", Level: 2, From: 21, Open: true},
		{Title: "Two", From: 61},
		{Title: "Three\nfour", Level: 2, From: 82, Open: true},
	}
	if !slices.Equal(got, want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
}
