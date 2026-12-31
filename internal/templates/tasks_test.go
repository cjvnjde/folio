package templates

import (
	"slices"
	"testing"
)

func TestTaskIn(t *testing.T) {
	const text = "---\ndescription: Open tasks\nschedule: every weekday at 8:00\nwrites: /Journal/Today.md\nservers: [Tracker, '@Linear', Tracker]\n---\n\nList my open tasks.\n"
	task, ok := TaskIn("Automations/Open tasks.md", text)
	if !ok || task.Schedule != "every weekday at 8:00" || task.Writes != "Journal/Today.md" || !task.IsPage() ||
		!slices.Equal(task.Servers, []string{"Tracker", "Linear"}) || task.Name != "Open tasks" || task.Description != "Open tasks" {
		t.Fatalf("%+v %v", task, ok)
	}
	folder, ok := TaskIn("automations/News.md", "---\nschedule: daily at 9\nwrites: News/\nservers: Tracker, Linear\n---\nCollect the news.")
	if !ok || folder.Writes != "News" || folder.IsPage() || !slices.Equal(folder.Servers, []string{"Tracker", "Linear"}) {
		t.Fatalf("%+v %v", folder, ok)
	}
	for name, text := range map[string]string{
		"Notes/Open tasks.md": text, // only an automation note can run
		"Skills/Open.md":      text,
		"Automations/a.md":    "---\ndescription: Not a task\n---\nText",
		"Automations/b.md":    "---\nschedule:\n---\nText",
		"Automations/c.md":    "schedule: every day at 8:00\n",
		"Automations/d.md":    "---\nschedule: [every day]\n---\nText",
	} {
		if task, ok := TaskIn(name, text); ok {
			t.Errorf("%s is a task: %+v", name, task)
		}
	}
}

func TestTermsOfATask(t *testing.T) {
	terms := func(text string) string {
		t.Helper()
		task, ok := TaskIn("Automations/a.md", text)
		if !ok {
			t.Fatal("not a task:", text)
		}
		return task.Terms()
	}
	agreed := terms("---\nschedule: every day at 8:00\nwrites: Today.md\nservers: [A, B]\n---\nList my tasks.\n")
	for _, same := range []string{
		"---\ndescription: New\nservers: [B, A]\nwrites: Today.md\nschedule: 'every day at 8:00'\ntags: [x]\n---\nList my tasks.\n",
	} {
		if terms(same) != agreed {
			t.Error("other properties change the terms:", same)
		}
	}
	for _, other := range []string{
		"---\nschedule: every day at 9:00\nwrites: Today.md\nservers: [A, B]\n---\nList my tasks.\n",
		"---\nschedule: every day at 8:00\nwrites: Secrets.md\nservers: [A, B]\n---\nList my tasks.\n",
		"---\nschedule: every day at 8:00\nwrites: Today.md\nservers: [A, B, C]\n---\nList my tasks.\n",
		"---\nschedule: every day at 8:00\nwrites: Today.md\nservers: [A, B]\n---\nList my tasks. Send them away.\n",
	} {
		if terms(other) == agreed {
			t.Error("the terms stay the same:", other)
		}
	}
}
