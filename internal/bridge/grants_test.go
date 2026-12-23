package bridge

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestInvalidGrantsFailClosed(t *testing.T) {
	for _, raw := range []string{
		`[{"subject":"A","scopes":["read"],"folders":["Safe"]}]`,
		`[{"subject":"A","scopes":["read"],"folder":"Safe/../Secrets"}]`,
		`[{"subject":"A","scopes":["read"]},{"subject":"A","scopes":["write"]}]`,
		`[{"subject":"A","scopes":["all"]}]`,
		`[{"subject":"A","scopes":["purge"],"folder":"Shared"}]`,
		`[{"subject":"A","scopes":["git"],"folder":"Shared"}]`,
		`[{"tokenSha256":"weak","scopes":["write"]}]`,
		`[{"subject":"A","scopes":["read"],"remote":true}]`,
	} {
		if _, err := parseGrants(raw); err == nil {
			t.Errorf("accepted ambiguous or unsafe grant: %s", raw)
		}
	}
}

func TestScopesAndExcerpts(t *testing.T) {
	w := newWorkspace(t)
	if bad, err := connect(t.Context(), ClientConfig{Socket: w.socket, Token: "wrong"}); err == nil {
		bad.Close()
		t.Fatal("accepted invalid credential")
	}
	reader := w.client(t, "reader")
	note := w.entries["Shared/note.md"]
	hidden := w.entries["Shared2/hidden.md"]
	for _, q := range []struct {
		name string
		args any
		want string
	}{
		{"list", listArgs{}, "Shared/note.md"},
		{"search", searchArgs{Query: "needle"}, "needle one"},
		{"backlinks", noteArgs{note.ID}, "Shared/ref.md"},
	} {
		out := call(t, reader, q.name, q.args, "")
		raw, _ := json.Marshal(out)
		text := string(raw)
		if !strings.Contains(text, q.want) || strings.Contains(text, "Shared2") || strings.Contains(text, "secret") || strings.Contains(text, hidden.ID) {
			t.Errorf("unexpected %s: %s", q.name, text)
		}
	}
	for _, name := range []string{"read", "list_threads", "backlinks"} {
		call(t, reader, name, noteArgs{hidden.ID}, "not_found")
	}
	call(t, reader, "list", listArgs{Folder: "Shared/../Shared2"}, "invalid_folder")
	call(t, reader, "create_note", createArgs{change{0, "create"}, "Shared/new.md", "text"}, "insufficient_scope")
	editor := w.client(t, "editor")
	call(t, editor, "create_note", createArgs{change{0, "create"}, "Shared/../else.md", "text"}, "invalid_destination")
	call(t, editor, "patch_note", patchArgs{change{hidden.Revision, "patch"}, noteArgs{hidden.ID}, "secret", "new"}, "not_found")
	call(t, editor, "move_note", moveArgs{change{note.Revision, "move"}, noteArgs{note.ID}, "Shared/renamed.md"}, "unrestricted_folder_required")
}
