package templates

import (
	"encoding/json/v2"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"folio/internal/vault"
)

// Written by Day.js, which web/src/vault/templates.test.ts checks.
func TestDateFormats(t *testing.T) {
	data, err := os.ReadFile("../../web/src/vault/templates.dates.json")
	if err != nil {
		t.Fatal(err)
	}
	var dates map[string]map[string]string
	if err := json.Unmarshal(data, &dates); err != nil || len(dates) == 0 {
		t.Fatal(err)
	}
	for at, formats := range dates {
		now, err := time.Parse("2006-01-02T15:04:05", at)
		if err != nil {
			t.Fatal(err)
		}
		for layout, want := range formats {
			if got := format(now, layout); got != want {
				t.Errorf("%s %q: got %q, want %q", at, layout, got, want)
			}
		}
	}
	now, _ := time.Parse(time.RFC3339, "2026-12-22T19:05:09-03:30")
	if got := format(now, "Z ZZ z"); got != "-03:30 -0330 GMT-3:30" {
		t.Error(got)
	}
}

func TestFill(t *testing.T) {
	now := time.Date(2026, 12, 22, 9, 5, 0, 0, time.UTC)
	for _, tc := range []struct{ text, title, want string }{
		{"{{date}} {{ time }} {{Title}} {{Where to?}}", "Porto", "2026-12-22 09:05 Porto {{Where to?}}"},
		{"{{date:dddd, D MMMM YYYY}} {{time: H.mm}}", "", "Tuesday, 22 December 2026 9.05"},
		{"# {{title}}", "", "# {{title}}"},
		{"---\nfolder: Trips\ntags: [trip]\n---\n\nText", "", "---\ntags: [trip]\n---\n\nText"},
		{"---\nfolder:\n  - Trips\n  - Work\n# Mine\ntags: [trip]\n---\nText", "", "---\n# Mine\ntags: [trip]\n---\nText"},
		{"---\nfolder: Trips\n---\n\nText", "", "Text"},
		{"---\nfolder: [Trips,\n  Work\n]\ntags: [trip]\n---\nText", "", "---\ntags: [trip]\n---\nText"},
		{"---\ntags: [trip]\nfolder: >\n  Trips\n---\nText", "", "---\ntags: [trip]\n---\nText"},
		{"---\r\nfolder: Trips\r\nx: 1\r\n---\r\n\r\nText\r\n", "", "---\r\nx: 1\r\n---\r\n\r\nText\r\n"},
		{"---\nname: {{title}}\nquote: \"{{title}}!\"\nday: {{date}}\ndue: {{When?}}\nby: \"{{Who?}}\"\ntags: [a, {{b}}]\n---\n", "A: \"b\"",
			"---\nname: \"A: \\\"b\\\"\"\nquote: \"A: \\\"b\\\"!\"\nday: 2026-12-22\ndue:\nby:\ntags: [a,]\n---\n"},
		{"---\nText {{x}}\n---\n", "", "---\nText {{x}}\n---\n"},
	} {
		if got := fill(tc.text, tc.title, now); got != tc.want {
			t.Errorf("%q:\n got %q\nwant %q", tc.text, got, tc.want)
		}
	}
	for name, want := range map[string]string{
		"A/Porto.md": "Porto", "🌍 Porto in June.md": "Porto in June", "👩🏽‍🚀 Mia.md": "Mia", "1️⃣ One.md": "One",
		"Untitled.md": "", "Untitled (3).md": "", "Untitled ideas.md": "Untitled ideas", "2026 plan.md": "2026 plan", "🎉party time.md": "🎉party time",
		"ℹ️ About.md": "About", "🇩🇪 Berlin.md": "Berlin", "🏴󠁧󠁢󠁳󠁣󠁴󠁿 Skye.md": "Skye", "🌍🌍 Both.md": "🌍🌍 Both", "№ 12.md": "№ 12",
	} {
		if got := title(name); got != want {
			t.Errorf("%s: %q", name, got)
		}
	}
}

func TestTemplatesOfAVault(t *testing.T) {
	dir := t.TempDir()
	for name, text := range map[string]string{
		"Templates/All.md":  "---\nfolder: /\n---\nAll {{title}}",
		"Templates/Trip.md": "---\nfolder: /Trips/\nname: {{title}} notes\n---\n{{Where?}} {{date}} {{ Where? }} {{When?}}",
		"Templates/Two.md":  "---\nfolder: [Trips/2026, Work]\n---\nTwo ![](p.png) [[Trip]] [t](Trip.md#x) <img width=\"3\" src='p.png'> [w](https://x.y) [b]({{Link}})",
		"Templates/None.md": "---\nfolder:\n---\nNone",
		"Templates/p.png":   "\x89PNG\r\n\x1a\n",
		"Notes/T.md":        "---\nfolder: Notes\n---\n",
	} {
		p := filepath.Join(dir, "vault", name)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	list := List(s, func(string) bool { return true })
	if len(list) != 4 || Folder(s) != "Templates" {
		t.Fatal(list)
	}
	trip := list[slices.IndexFunc(list, func(t Template) bool { return t.Path == "Templates/Trip.md" })]
	if !slices.Equal(trip.Blanks, []string{"Where?", "When?"}) || !slices.Equal(trip.Folders, []string{"Trips"}) {
		t.Fatal(trip)
	}
	now := time.Date(2026, 12, 22, 9, 5, 0, 0, time.UTC)
	for name, want := range map[string]string{
		"A.md":               "All A",
		"Trips/A.md":         "---\nname: A notes\n---\n{{Where?}} 2026-12-22 {{ Where? }} {{When?}}",
		"trips/2025/A.md":    "---\nname: A notes\n---\n{{Where?}} 2026-12-22 {{ Where? }} {{When?}}",
		"Trips/2026/M/A.md":  "Two ![](../../../Templates/p.png) [[Trip]] [t](../../../Templates/Trip.md#x) <img width=\"3\" src='../../../Templates/p.png'> [w](https://x.y) [b]({{Link}})",
		"Tripsy/Untitled.md": "All {{title}}",
	} {
		got, ok := For(list, name)
		if text := got.Text(s, name, now); !ok || text != want {
			t.Errorf("%s:\n got %q\nwant %q", name, text, want)
		}
	}
	for _, name := range []string{"Templates/A.md", "Project.md", "Trips/🧳 Project.md"} {
		if _, ok := For(list, name); ok {
			t.Errorf("%s started from a template", name)
		}
	}
	if text := trip.Text(s, "Templates/Copy.md", now); text != trip.text {
		t.Error(text)
	}
	if list := List(s, func(name string) bool { return name == "Templates/All.md" }); len(list) != 1 {
		t.Error(list)
	}
}

func TestATemplateForAFolderInAnotherForm(t *testing.T) {
	const one, two = "\u00dcbungen", "U\u0308bungen"
	for _, names := range [][2]string{{one, two}, {two, one}} {
		list := []Template{{Path: "All.md", Folders: []string{"/"}}, {Path: "Own.md", Folders: []string{names[0]}}}
		for name, want := range map[string]string{
			names[1] + "/A.md":     "Own.md",
			names[1] + "/B/A.md":   "Own.md",
			names[1] + "2/A.md":    "All.md",
			"Notes/" + one + ".md": "All.md",
		} {
			if got, ok := For(list, name); !ok || got.Path != want {
				t.Errorf("%q starts from %q", name, got.Path)
			}
		}
	}
}

// The browser fills in the same ones, in web/src/vault/templates.test.ts.
func TestATitleInAProperty(t *testing.T) {
	data, err := os.ReadFile("../../web/src/vault/templates.titles.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct{ Name, Template, Title, Want string }
	if err := json.Unmarshal(data, &cases, json.MatchCaseInsensitiveNames(true)); err != nil || len(cases) == 0 {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 22, 9, 5, 0, 0, time.UTC)
	for _, tc := range cases {
		if got := fill("---\n"+tc.Template+"\n---\nText", tc.Title, now); got != "---\n"+tc.Want+"\n---\nText" {
			t.Errorf("%s:\n got %q\nwant %q", tc.Name, got, tc.Want)
		}
	}
}
