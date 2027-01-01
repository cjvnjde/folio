package tools

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

func TestUseSkillListsAndLoads(t *testing.T) {
	dir := t.TempDir()
	for name, text := range map[string]string{
		"Skills/Meeting notes.md":                       "---\ndescription: Turn rough notes into minutes\nfolder: Work\nservers: [Tracker]\n---\nMinutes for {{title}} on {{date}} from [plan](../Work/Plan.md).",
		"Skills/Literature review/SKILL.md":             "---\ndescription: Systematic literature review\n---\nFollow the checklist in references/PRISMA.md.",
		"Skills/Literature review/references/PRISMA.md": "PRISMA steps",
		"Skills/Long.md":                                "---\nmanual: true\n---\n" + strings.Repeat("One more rule.\n", 3000),
		"Skills/Private.md":                             "---\ndescription: Only on demand\nmanual: true\n---\nSecret workflow.",
		"Work/Q1 Sync.md":                               "Raw notes",
		"Work/Plan.md":                                  "Plan",
	} {
		p := filepath.Join(dir, "vault", name)
		if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	store, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	noteEntry, ok := At(store, "Work/Q1 Sync.md")
	if !ok {
		t.Fatal("missing note")
	}
	call := &Call{
		Files:  store,
		Note:   noteEntry.ID,
		Now:    time.Date(2026, 12, 22, 9, 5, 0, 0, time.UTC),
		Limits: Limits{Read: 32 << 10},
	}

	listed, err := useSkill.Run(call, []byte(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	if listed["folder"] != "Skills" {
		t.Fatalf("folder = %v", listed["folder"])
	}
	skills, _ := listed["skills"].([]Fields)
	if len(skills) != 4 {
		t.Fatalf("skills = %+v", skills)
	}

	loaded, err := useSkill.Run(call, []byte(`{"name":"Meeting notes"}`))
	if err != nil {
		t.Fatal(err)
	}
	if loaded["path"] != "Skills/Meeting notes.md" || loaded["title"] != "Meeting notes" {
		t.Fatalf("loaded = %+v", loaded)
	}
	if got := loaded["text"].(string); !strings.Contains(got, "Minutes for Q1 Sync on 2026-12-22 from [plan](Work/Plan.md).") {
		t.Errorf("text = %q", got)
	}
	if servers, _ := loaded["servers"].([]string); !slices.Equal(servers, []string{"Tracker"}) {
		t.Errorf("servers = %v", servers)
	}

	lit, err := useSkill.Run(call, []byte(`{"name":"/literature review"}`))
	if err != nil {
		t.Fatal(err)
	}
	if files, _ := lit["files"].([]string); !slices.Equal(files, []string{"Skills/Literature review/references/PRISMA.md"}) {
		t.Errorf("files = %v", files)
	}

	// The start of a long one says where the other lines are.
	if loaded["aboutMore"] != nil {
		t.Errorf("a whole skill says %q", loaded["aboutMore"])
	}
	long, err := useSkill.Run(call, []byte(`{"name":"Long"}`))
	if err != nil {
		t.Fatal(err)
	}
	if about, _ := long["aboutMore"].(string); len(long["text"].(string)) > skillBytes || long["more"] != true || !strings.Contains(about, "Call read") {
		t.Errorf("a long skill says %q", about)
	}

	if _, err := useSkill.Run(call, []byte(`{"name":"Missing"}`)); err == nil {
		t.Fatal("expected not_found error")
	} else if p, ok := AsProblem(err); !ok || p.Code != "not_found" || !strings.Contains(p.Message, "Meeting notes") {
		t.Errorf("unexpected error: %v", err)
	}
}
