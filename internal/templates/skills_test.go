package templates

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"folio/internal/vault"
)

func TestSkillsOfAVault(t *testing.T) {
	dir := t.TempDir()
	for name, text := range map[string]string{
		"Skills/Meeting notes.md":                       "---\ndescription: \" Turn notes into minutes \"\nfolder: Work\nservers: [Tracker, '@Linear']\n---\n\nMinutes on {{date:D MMMM}} for {{Who?}} from [ideas](../Work/Ideas.md). {{title}}\n",
		"Skills/Writing/Press release.md":               "---\ndescription: Write a press release\nmanual: true\n---\nKeep it crisp.",
		"Skills/Literature review/SKILL.md":             "---\ndescription: Conduct a systematic literature review\nfolder: [Studies/Thesis, Research]\n---\nFollow [the checklist](references/PRISMA.md).",
		"Skills/Literature review/references/PRISMA.md": "Checklist items",
		"Skills/Literature review/example.md":           "Example output",
		"Skills/Broken.md":                              "---\ndescription: [a, b]\n---\nText",
		"Notes/Skills/No.md":                            "Not a skill",
		"Skills.md":                                     "Not a skill",
		"Templates/Anything.md":                         "---\nfolder: /\n---\nAnything {{title}}",
		"Work/Ideas.md":                                 "Ideas",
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

	list := Skills(s)
	var names []string
	for _, sk := range list {
		names = append(names, sk.Name)
	}
	if want := []string{"Broken", "Literature review", "Meeting notes", "Writing/Press release"}; !slices.Equal(names, want) {
		t.Fatalf("got %v, want %v", names, want)
	}

	lit, ok := FindSkill(list, "literature review")
	if !ok || lit.Dir != "Skills/Literature review" || lit.Path != "Skills/Literature review/SKILL.md" || lit.Title != "Literature review" {
		t.Fatalf("lit: %+v %v", lit, ok)
	}
	if want := []string{"Skills/Literature review/example.md", "Skills/Literature review/references/PRISMA.md"}; !slices.Equal(lit.Files, want) {
		t.Errorf("lit.Files = %v, want %v", lit.Files, want)
	}
	if !lit.AutoTrigger() || !lit.AppliesTo("Studies/Thesis/Ch1.md") || !lit.AppliesTo("Research/Paper.md") || lit.AppliesTo("Work/Budget.md") {
		t.Errorf("lit scoping failed: %+v", lit)
	}

	meeting, ok := FindSkill(list, "/Meeting notes")
	if !ok || meeting.Description != "Turn notes into minutes" || !slices.Equal(meeting.Folders, []string{"Work"}) || !slices.Equal(meeting.Servers, []string{"Tracker", "Linear"}) {
		t.Fatalf("meeting: %+v %v", meeting, ok)
	}
	if !meeting.AutoTrigger() || !meeting.AppliesTo("Work/Q1.md") || meeting.AppliesTo("Personal/Note.md") {
		t.Errorf("meeting scoping failed: %+v", meeting)
	}
	now := time.Date(2026, 12, 22, 9, 5, 0, 0, time.UTC)
	got := meeting.Text(s, "", "Q1 Sync", map[string]string{"Who?": "Ana"}, now)
	if want := "Minutes on 22 December for Ana from [ideas](Work/Ideas.md). Q1 Sync"; got != want {
		t.Errorf("\n got %q\nwant %q", got, want)
	}

	press, ok := FindSkill(list, "Press release")
	if !ok || press.Name != "Writing/Press release" || press.AutoTrigger() || !press.Manual || !press.AppliesTo("Anywhere/Note.md") {
		t.Fatalf("press: %+v %v", press, ok)
	}

	broken, _ := FindSkill(list, "Broken")
	if broken.Description != "" || broken.AutoTrigger() {
		t.Errorf("broken: %+v", broken)
	}

	// Notes in Skills/ or Automations/ never start from a default template.
	tmpls := List(s, func(string) bool { return true })
	for _, target := range []string{"Skills/New.md", "Automations/Daily.md"} {
		if _, ok := For(tmpls, target); ok {
			t.Errorf("%s started from a template", target)
		}
		if text := tmpls[0].Text(s, target, now); text != tmpls[0].text {
			t.Errorf("%s expanded blanks: %s", target, text)
		}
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
