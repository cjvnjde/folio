package bridge

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

func TestThreadScopeAndRetry(t *testing.T) {
	w := newWorkspace(t)
	note := w.entries["Shared/note.md"]
	now := time.Now().UTC()
	r, err := w.store.Apply(vault.Operation{Kind: "thread", OpID: "thread", EntityID: note.ID, DeviceID: "browser", DeviceSequence: 1, EditedAt: now, BaseRevision: note.Revision,
		Thread: &vault.Thread{ID: "thread", DocumentID: note.ID, BaseRevision: note.Revision, From: 0, To: 6, Quote: "needle", Visible: "needle", Status: "open", UpdatedAt: now,
			Messages: []vault.Message{{ID: "first", Author: "owner", Text: "Review", At: now}}}})
	if err != nil {
		t.Fatal(err)
	}
	c := w.client(t, "commenter")
	call(t, c, "read", fields{"id": note.ID}, "insufficient_scope")
	args := changing(r.Revision, "reply", fields{"id": note.ID, "threadId": "thread", "text": "Done"})
	call(t, c, "reply", args, "")
	call(t, c, "reply", args, "")
	doc, err := w.store.Read(note.ID)
	if err != nil {
		t.Fatal(err)
	}
	call(t, c, "resolve", changing(doc.Revision, "resolve", fields{"id": note.ID, "threadId": "thread"}), "")
	reader := w.client(t, "reader")
	threads := call(t, reader, "list_threads", fields{"id": note.ID}, "")
	data, _ := json.Marshal(threads)
	if strings.Count(string(data), `"Done"`) != 1 || !strings.Contains(string(data), `"status":"resolved"`) {
		t.Errorf("wrong discussion: %s", data)
	}
}

func TestThreadOnRepeatedText(t *testing.T) {
	w := newWorkspace(t)
	client := w.client(t, "operator")
	note := call(t, client, "create_note", map[string]any{"path": "Repeated.md", "text": "🌱x\r\nx", "expectedRevision": 0, "idempotencyKey": "create"}, "")
	args := map[string]any{"id": note["id"], "quote": "x", "text": "Which?", "expectedRevision": note["revision"], "idempotencyKey": "comment"}
	call(t, client, "create_thread", args, "text_mismatch")
	args["from"] = 1
	call(t, client, "create_thread", args, "invalid_offset")
	args["from"] = 3
	thread := call(t, client, "create_thread", args, "")
	threads := call(t, client, "list_threads", map[string]any{"id": note["id"]}, "")["threads"].([]any)
	if len(threads) != 1 || threads[0].(map[string]any)["from"] != json.Number("5") {
		t.Fatal(threads)
	}
	for _, method := range []string{"resolve", "reopen", "reanchor_thread", "delete_thread"} {
		a := map[string]any{"id": note["id"], "threadId": thread["threadId"], "expectedRevision": thread["revision"], "idempotencyKey": method}
		if method == "reanchor_thread" {
			a["quote"] = "🌱"
		}
		thread["revision"] = call(t, client, method, a, "")["revision"]
	}
}

func TestThreadsOfANoteWithAHashInItsName(t *testing.T) {
	w := newWorkspace(t)
	client := w.client(t, "operator")
	note := call(t, client, "create_note", changing(0, "create", fields{"path": "Shared/C# notes.md", "text": "# Intro\n\nText"}), "")
	comment := changing(note["revision"], "comment", fields{"id": note["id"], "quote": "Text", "text": "Which?"})
	thread := call(t, client, "create_thread", comment, "")
	for _, id := range []string{"Shared/C# notes.md", "https://notes.example/n/" + note["id"].(string) + "#intro"} {
		if threads, _ := call(t, client, "list_threads", fields{"id": id}, "")["threads"].([]any); len(threads) != 1 {
			t.Errorf("%s: got %v", id, threads)
		}
	}
	link := "https://notes.example/n/" + note["id"].(string) + "#comment-" + thread["threadId"].(string)
	if threads, _ := call(t, client, "list_threads", fields{"id": link}, "")["threads"].([]any); len(threads) != 1 {
		t.Errorf("a link to the discussion gave %v", threads)
	}
	call(t, client, "list_threads", fields{"id": link + "x"}, "not_found")
}
