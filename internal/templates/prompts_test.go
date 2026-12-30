package templates

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"folio/internal/vault"
)

func TestPromptsOfAVault(t *testing.T) {
	dir := t.TempDir()
	for name, text := range map[string]string{
		"Prompts/Trip.md":       "---\ndescription: \" A plan for {{Where?}} \"\n---\n\nPlan {{Where?}} for {{ Who? }} on {{date:D MMMM}} from [ideas](../Trips/Ideas.md). {{title}}\n",
		"Prompts/Work/Week.md":  "What is open?",
		"Prompts/Broken.md":     "---\ndescription: [a, b]\n---\nText",
		"Notes/Prompts/No.md":   "No",
		"Prompts.md":            "No",
		"Templates/Anything.md": "---\nfolder: /\n---\nAnything {{title}}",
		"Trips/Ideas.md":        "Ideas",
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
	list := Prompts(s)
	slices.SortFunc(list, func(a, b Prompt) int { return len(a.Name) - len(b.Name) })
	if len(list) != 3 || list[0].Name != "Trip" || list[1].Name != "Broken" || list[2].Name != "Work/Week" {
		t.Fatalf("%+v", list)
	}
	trip := list[0]
	if trip.Description != "A plan for" || list[1].Description != "" {
		t.Errorf("%q %q", trip.Description, list[1].Description)
	}
	if want := []string{"Where?", "Who?", "title"}; !slices.Equal(trip.Blanks, want) {
		t.Errorf("%v", trip.Blanks)
	}
	now := time.Date(2026, 12, 22, 9, 5, 0, 0, time.UTC)
	got := trip.Text(s, map[string]string{"Who?": "Ana & {{Ben}}", "Where?": " ", "Other": "x"}, now)
	if want := "Plan {{Where?}} for Ana & {{Ben}} on 22 December from [ideas](Trips/Ideas.md). {{title}}"; got != want {
		t.Errorf("\n got %q\nwant %q", got, want)
	}
	// A note in the folder of prompts never starts from a template.
	templates := List(s, func(string) bool { return true })
	if _, ok := For(templates, "Prompts/New.md"); ok {
		t.Error("a prompt started from a template")
	}
	if text := templates[0].Text(s, "Prompts/New.md", now); text != templates[0].text {
		t.Error(text)
	}
}

func TestDescription(t *testing.T) {
	if got := Description("---\ndescription: \" Short: note \"\n---\nBody"); got != "Short: note" {
		t.Fatalf("Description = %q", got)
	}
	if got := Description("---\ndescription: [a, b]\n---\nBody"); got != "" {
		t.Fatalf("list Description = %q", got)
	}
}
