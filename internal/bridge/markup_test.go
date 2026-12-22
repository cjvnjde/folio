package bridge

import (
	"encoding/json"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestTagsAndTemplatesStayInsideTheGrant(t *testing.T) {
	s, _ := localWorkspace(t)
	for path, text := range map[string]string{
		"Shared/Trip.md":       "Go #trip/hiking",
		"Shared/Plan.md":       "---\ntags: [Trip]\n---\nneedle",
		"Shared2/Private.md":   "#secret #trip needle",
		"Templates/Meeting.md": "---\nfolder: Shared2\n---\n# {{title}}\n{{date}} {{Who?}} ![](a.png)",
	} {
		id := digest(path)[:32]
		if _, err := s.Apply(vault.Operation{Kind: "create", EntityID: id, Path: path, Text: text, DeviceID: "test-" + id, DeviceSequence: 1, OpID: "add-" + id}); err != nil {
			t.Fatal(path, err)
		}
	}
	text := func(out map[string]any) string {
		data, err := json.Marshal(out)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	reader, operator := localClient(t, "reader"), localClient(t, "operator")

	if got := text(call(t, reader, "list_tags", listArgs{}, "")); !strings.EqualFold(got, `{"tags":[{"name":"trip","notes":1},{"name":"trip/hiking","notes":1}]}`) {
		t.Error(got)
	}
	if got := text(call(t, operator, "list_tags", listArgs{Folder: "Shared2"}, "")); !strings.Contains(got, "secret") || strings.Contains(got, "hiking") {
		t.Error(got)
	}
	call(t, reader, "list_tags", listArgs{Folder: "Shared2"}, "invalid_folder")
	for _, tc := range []struct {
		args searchArgs
		want int
	}{
		{searchArgs{Tag: "#trip"}, 2},
		{searchArgs{Tag: "trip", Query: "needle"}, 1},
		{searchArgs{Tag: "secret"}, 0},
	} {
		if hits := call(t, reader, "search", tc.args, "")["hits"].([]any); len(hits) != tc.want {
			t.Errorf("%+v: %v", tc.args, hits)
		}
	}
	call(t, reader, "search", searchArgs{}, "invalid_query")

	// A template outside the grant doesn't exist for its owner.
	if got := text(call(t, reader, "list_templates", templatesArgs{}, "")); got != `{"templates":[]}` {
		t.Error(got)
	}
	call(t, reader, "fill_template", fillArgs{Path: "Shared2/New.md"}, "invalid_destination")
	listed := call(t, operator, "list_templates", templatesArgs{}, "")
	template := listed["templates"].([]any)[0].(map[string]any)
	if listed["folder"] != "Templates" || template["path"] != "Templates/Meeting.md" || !strings.Contains(text(template), `"blanks":["Who?"],"folders":["Shared2"]`) {
		t.Error(text(listed))
	}
	call(t, reader, "fill_template", fillArgs{Path: "Shared/New.md", ID: template["id"].(string)}, "not_found")
	args := fillArgs{Path: "Shared2/Weekly.md", Now: "2026-12-22T09:05:00+01:00"}
	filled := call(t, operator, "fill_template", args, "")
	if filled["text"] != "# Weekly\n2026-12-22 {{Who?}} ![](a.png)" {
		t.Error(text(filled))
	}
	args.Path = "Shared/Other.md"
	if out := call(t, operator, "fill_template", args, ""); out["text"] != "" {
		t.Error(text(out))
	}
	args.ID = template["id"].(string)
	if out := call(t, operator, "fill_template", args, ""); !strings.HasPrefix(out["text"].(string), "# Other") {
		t.Error(text(out))
	}
	args.Now = "now"
	call(t, operator, "fill_template", args, "invalid_arguments")
	// The commenter cannot read anything.
	call(t, localClient(t, "commenter"), "list_tags", listArgs{}, "insufficient_scope")
}
