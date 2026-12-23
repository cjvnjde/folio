package bridge

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"folio/internal/vault"
)

func TestOutlineKeepsMarkdownAndUTF16Offsets(t *testing.T) {
	w := newWorkspace(t)
	client := w.client(t, "editor")
	const body = "😀\r\n\r\n## A **B** ##\r\n\r\nÜberblick\r\n---------\r\n\r\n" +
		"~~~md\n# example\n~~~\n"
	note := call(t, client, "create_note", changing(0, "outline", fields{"path": "Shared/outline.md", "text": body}), "")
	rows := call(t, client, "outline", fields{"id": note["id"].(string)}, "")["headings"].([]any)
	if len(rows) != 2 {
		t.Fatal(rows)
	}
	for i, want := range []struct {
		text string
		from json.Number
	}{{"A **B**", "9"}, {"Überblick", "23"}} {
		h := rows[i].(map[string]any)
		if h["text"] != want.text || h["level"] != json.Number("2") || h["from"] != want.from {
			t.Fatal(h)
		}
	}
}

func TestLookupFollowsCopiedLinks(t *testing.T) {
	w := newWorkspace(t)
	reader := w.client(t, "reader")
	create := func(id, path string) {
		t.Helper()
		if _, err := w.store.Apply(vault.Operation{OpID: path, DeviceID: "test", EntityID: id, Kind: "create", FileKind: "note", Path: path, EditedAt: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	const id = "f57b28b8-61b5-42f3-bf0f-48a11f32b172"
	create(id, "Shared/Launch plan.md")
	create("f57b28b861b542f3bf0f48a11f32b173", "Shared2/Private.md")
	for _, link := range []string{
		"https://notes.example/n/launch-plan-4fz7ua#comment-passage",
		"/n/older-name-4fz7ua",
		"https://notes.example/n/" + id,
	} {
		if entry := call(t, reader, "lookup", fields{"path": link}, "")["entry"].(map[string]any); entry["id"] != id {
			t.Errorf("%s found %v", link, entry)
		}
	}
	call(t, reader, "lookup", fields{"path": "/n/private-4fz7ub"}, "not_found")
	call(t, reader, "lookup", fields{"path": "/n/launch-plan"}, "not_found")
	// This ID has the same short code.
	create("f57b28b861b542f3bf0f48a1a0f1c172", "Shared/Other.md")
	call(t, reader, "lookup", fields{"path": "/n/launch-plan-4fz7ua"}, "not_found")
	call(t, reader, "lookup", fields{"path": "/n/launch-plan-e4fz7ua"}, "")
}

func TestOutlineLeavesOutPropertiesAndComments(t *testing.T) {
	w := newWorkspace(t)
	client := w.client(t, "editor")
	const body = "---\ntags: [trip]\nstatus: open\n---\n# One\n\n%%\n\n# Hidden\n\n%%\n"
	note := call(t, client, "create_note", changing(0, "outline", fields{"path": "Shared/outline.md", "text": body}), "")
	rows := call(t, client, "outline", fields{"id": note["id"].(string)}, "")["headings"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["text"] != "One" {
		t.Fatal(rows)
	}
}

func TestOutboundLinksStayInsideTheGrant(t *testing.T) {
	w := newWorkspace(t)
	paths := func(token, id string) []string {
		t.Helper()
		paths := []string{}
		for _, hit := range call(t, w.client(t, token), "outbound_links", fields{"id": id}, "")["hits"].([]any) {
			paths = append(paths, hit.(map[string]any)["path"].(string))
		}
		return paths
	}
	note := call(t, w.client(t, "editor"), "create_note", changing(0, "links", fields{"path": "Shared/links.md", "text": "[one](note.md) ![](ref.md) [two](../Shared2/hidden.md) [gone](gone.md)"}), "")["id"].(string)
	if got := paths("reader", note); !slices.Equal(got, []string{"Shared/note.md", "Shared/ref.md"}) {
		t.Error(got)
	}
	if got := paths("operator", note); !slices.Equal(got, []string{"Shared/note.md", "Shared/ref.md", "Shared2/hidden.md"}) {
		t.Error(got)
	}
	if got := paths("reader", w.entries["Shared/note.md"].ID); len(got) != 0 {
		t.Error(got)
	}
	call(t, w.client(t, "reader"), "outbound_links", fields{"id": w.entries["Shared2/hidden.md"].ID}, "not_found")
}
