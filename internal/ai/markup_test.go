package ai

import (
	"encoding/json/v2"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"folio/internal/vault"
)

func addNotes(t *testing.T, store *vault.Store, notes map[string]string) {
	t.Helper()
	for path, text := range notes {
		id := strings.NewReplacer("/", "-", " ", "-", ".", "-").Replace(path)
		if _, err := store.Apply(vault.Operation{Kind: "create", EntityID: id, Path: path, Text: text, DeviceID: "test-" + id, DeviceSequence: 1, OpID: "add-" + id}); err != nil {
			t.Fatal(path, err)
		}
	}
}

func TestTagsAndTemplatesInARequest(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1].Content
		expect := func(want string) {
			t.Helper()
			var a, b any
			if json.Unmarshal([]byte(last), &a) != nil || json.Unmarshal([]byte(want), &b) != nil || !reflect.DeepEqual(a, b) {
				t.Errorf("got %s\nwant %s", last, want)
			}
		}
		switch len(in.Messages) {
		case 2:
			if in.Now != "Tuesday, 2026-12-22T23:30:00+01:00" {
				t.Error(in.Now)
			}
			sendTool(w, "tags", "list_tags", `{}`)
		case 4:
			expect(`{"tags":[{"name":"food","notes":1},{"name":"Trip","notes":2},{"name":"trip/hiking","notes":1}]}`)
			sendTool(w, "tagged", "search_vault", `{"tag":"#trip","query":"ridge"}`)
		case 6:
			if !strings.Contains(last, "Alps.md") || strings.Contains(last, "Porto.md") {
				t.Error(last)
			}
			sendTool(w, "templates", "list_templates", `{}`)
		case 8:
			expect(`{"folder":"Templates","templates":[{"path":"Templates/Trip.md","folders":["Trips"],"blanks":["Where to?"]}]}`)
			sendTool(w, "fill", "fill_template", `{"path":"Trips/Kyoto.md"}`)
		case 10:
			expect(`{"template":"Templates/Trip.md","text":"---\ntags: [trip]\n---\n# Kyoto\n{{Where to?}} on 2026-12-22"}`)
			sendTool(w, "finish", "update_vault", `{"reply":"Created","files":[{"kind":"create_note","path":"Trips/Kyoto.md","text":"# Kyoto\nJapan on 2026-12-22"}]}`)
		}
	})
	addNotes(t, store, map[string]string{
		"Trips/Alps.md":     "A ridge #trip/hiking",
		"Trips/Porto.md":    "#food and no ridges",
		"Templates/Trip.md": "---\nfolder: Trips\ntags: [trip]\n---\n# {{title}}\n{{Where to?}} on {{date}}",
	})
	addNotes(t, store, map[string]string{"Plan.md": "#Trip #trip"})
	q := snapshot("markup", "one two")
	q.Now = "2026-12-22T23:30:00+01:00"
	if _, done := runEvents(t, mux, q); done.Error != "" || len(done.Actions) != 1 {
		t.Fatal(done)
	}
	q = snapshot("clock", "one two")
	q.Now = "today"
	call(t, mux, "POST", "/api/ai/runs", q, 400)
}

func TestTagSearchAndTemplateLimits(t *testing.T) {
	s, store, _ := fixture(t, func(http.ResponseWriter, *http.Request, providerInput) { t.Error("unexpected provider call") })
	notes := map[string]string{
		"Templates/Long.md": strings.Repeat("Long ", templateBytes),
		"Templates/Plan.md": "{{title}} {{Goal}}",
	}
	var many strings.Builder
	for i := range 205 {
		fmt.Fprintf(&many, "#t%d ", i)
	}
	notes["Many.md"] = many.String()
	addNotes(t, store, notes)
	w, err := s.prepare(snapshot("limits", "one two"))
	if err != nil {
		t.Fatal(err)
	}
	w.ctx = t.Context()
	ask := func(name, args string) string {
		t.Helper()
		var c toolCall
		c.Function.Name, c.Function.Arguments = name, args
		result, err := w.lookup(c)
		if err != nil {
			return err.Error()
		}
		data, err := json.Marshal(result)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	for _, tc := range []struct{ name, args, want string }{
		{"search_vault", `{"tag":"t7"}`, `"excerpt":"#t0 #t1`},
		{"search_vault", `{"tag":"unknown"}`, `{"matches":[]}`},
		{"list_tags", `{}`, `"next":{"offset":200}`},
		{"list_tags", `{"offset":-1}`, "Pass next unchanged"},
		{"list_tags", `{"name":"x"}`, "Invalid arguments"},
		{"fill_template", `{"path":"New.md"}`, "No template is set"},
		{"fill_template", `{"path":"Main.md","template":"templates/plan.md"}`, `"text":"Main {{Goal}}"`},
		{"fill_template", `{"path":"New.md","template":"Main.md"}`, "Template not found"},
		{"fill_template", `{"path":"New.md","template":"Templates/Long.md"}`, "too long"},
		{"fill_template", `{"path":"../New.md"}`, "path from the root"},
	} {
		if got := ask(tc.name, tc.args); !strings.Contains(got, tc.want) {
			t.Errorf("%s %s: %s", tc.name, tc.args, got[:min(len(got), 300)])
		}
	}
}
