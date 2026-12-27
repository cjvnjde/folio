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
		{"list", fields{}, "Shared/note.md"},
		{"search", fields{"query": "needle"}, "needle one"},
		{"backlinks", fields{"id": note.ID}, "Shared/ref.md"},
	} {
		out := call(t, reader, q.name, q.args, "")
		raw, _ := json.Marshal(out)
		text := string(raw)
		if !strings.Contains(text, q.want) || strings.Contains(text, "Shared2") || strings.Contains(text, "secret") || strings.Contains(text, hidden.ID) {
			t.Errorf("unexpected %s: %s", q.name, text)
		}
	}
	for _, name := range []string{"read", "list_threads", "backlinks"} {
		call(t, reader, name, fields{"id": hidden.ID}, "not_found")
	}
	call(t, reader, "list", fields{"folder": "Shared/../Shared2"}, "invalid_folder")
	call(t, reader, "create_note", changing(0, "create", fields{"path": "Shared/new.md", "text": "text"}), "insufficient_scope")
	editor := w.client(t, "editor")
	call(t, editor, "create_note", changing(0, "create", fields{"path": "Shared/../else.md", "text": "text"}), "invalid_destination")
	call(t, editor, "patch_note", changing(hidden.Revision, "patch", fields{"id": hidden.ID, "edits": []any{fields{"expectedText": "secret", "replacement": "new"}}}), "not_found")
}

func TestAGrantForAFolderThatDoesNotExist(t *testing.T) {
	w := newWorkspace(t, func(c *Config) {
		c.Grants = `[{"tokenSha256":"` + digest("early") + `","scopes":["read","write"],"folder":"Later"}]`
	})
	out := call(t, w.client(t, "early"), "create_note", changing(0, "create", fields{"path": "Later/new.md", "text": "text"}), "invalid_destination")
	if !strings.Contains(out["message"].(string), "Later doesn't exist") {
		t.Error(out)
	}
}
