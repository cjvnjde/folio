package ai

import (
	"net/http"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestPlanDoesNotWriteAndHistoryNeedsBrowserOutcome(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Instruction == "follow up" {
			if len(in.History) != 2 || !strings.Contains(in.History[1].Text, "skipped") {
				t.Errorf("wrong history: %v", in.History)
			}
			sendChunks(w, "ok")
			return
		}
		switch len(in.Messages) {
		case 2:
			sendTool(w, "find", "search_vault", `{"query":"not attached"}`)
		case 4:
			if !strings.Contains(in.Messages[3].Content, "Other.md") {
				t.Error("missing result")
			}
			sendTool(w, "read", "read_note", `{"path":"Other.md"}`)
		case 6:
			if !strings.Contains(in.Messages[5].Content, "not attached") {
				t.Error("missing note")
			}
			sendTool(w, "finish", "update_vault", `{"reply":"Updated files","edits":[{"regionId":"note-1","expected":"attached","replacement":"here"}],"files":[{"kind":"create_note","path":"Folder/New.md","text":"new"},{"kind":"move","path":"Other.md","to":"Folder/Moved.md"}]}`)
		default:
			t.Error("unexpected round")
		}
	})
	q := snapshot("plan", "one two")
	q.ConversationID = "conversation"
	_, done := runEvents(t, mux, q)
	if done.Error != "" || len(done.Actions) != 3 || done.Actions[0].Entry.ID != "other" || done.Actions[0].Edits[0].From != 4 {
		t.Fatal(done)
	}
	if doc, _ := store.Read("other"); doc.Text != "not attached" || doc.Path != "Other.md" {
		t.Fatal("server wrote the proposal")
	}
	get := func() string { return string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)) }
	if !strings.Contains(get(), "unconfirmed") || strings.Contains(get(), "Updated files") {
		t.Fatal(get())
	}
	path := "/api/ai/runs/plan/outcome"
	for _, tc := range []struct {
		label string
		want  int
	}{{"bad", 400}, {"skipped", 200}, {"skipped", 200}, {"applied", 409}} {
		call(t, mux, "PUT", path, map[string]string{"outcome": tc.label}, tc.want)
	}
	if !strings.Contains(get(), "skipped") || strings.Contains(get(), "Updated files") {
		t.Fatal(get())
	}
	q.ID = "follow"
	q.Prompt = "follow up"
	if _, done = runEvents(t, mux, q); done.Reply != "ok" {
		t.Fatal(done)
	}
}

func TestWorkspaceRejectsStaleUnknownAndOverwritingActions(t *testing.T) {
	s, store, _ := fixture(t, func(http.ResponseWriter, *http.Request, providerInput) { t.Error("unexpected provider call") })
	w, err := s.prepare(snapshot("plan", "one two"))
	if err != nil {
		t.Fatal(err)
	}
	for _, args := range []string{
		`{"files":[{"kind":"move","path":"Extra.md","to":"Main.md"}]}`,
		`{"files":[{"kind":"create_note","path":"../x.md","text":""}]}`,
		`{"files":[{"kind":"delete","path":"Other.md"}]}`,
		`{"edits":[{"regionId":"note-1","expected":"not","replacement":"already"}]}`,
	} {
		if _, err = w.plan(strings.Replace(args, "{", `{"reply":"ok",`, 1)); err == nil {
			t.Error(args)
		}
	}
	var call toolCall
	call.Function.Name = "read_note"
	call.Function.Arguments = `{"path":"Other.md"}`
	if _, err = w.lookup(t.Context(), call); err != nil {
		t.Fatal(err)
	}
	if _, err = store.Apply(vault.Operation{Kind: "edit", OpID: "other-edit", EntityID: "other", DeviceID: "test", DeviceSequence: 4, BaseRevision: 1, Text: "changed"}); err != nil {
		t.Fatal(err)
	}
	if _, err = w.plan(`{"reply":"ok","edits":[{"regionId":"note-1","expected":"not","replacement":"now"}]}`); err != errSnapshot {
		t.Fatal(err)
	}
}

func TestPlanReservesImplicitParentsAndMovedChildren(t *testing.T) {
	s, store, _ := fixture(t, nil)
	_, err := store.Apply(vault.Operation{Kind: "create", OpID: "child", EntityID: "nested", Path: "Notes/Child.md", DeviceID: "test", DeviceSequence: 4})
	if err != nil {
		t.Fatal(err)
	}
	w, err := s.prepare(snapshot("plan", "one two"))
	if err != nil {
		t.Fatal(err)
	}
	attempt := func(files string) (RunEvent, error) {
		return w.plan(`{"reply":"ok","files":[` + files + `]}`)
	}
	const rename = `{"kind":"move","path":"Notes","to":"Archive"},`
	for _, files := range []string{
		`{"kind":"create_note","path":"New/File.md","text":""},{"kind":"create_folder","path":"New"}`,
		rename + `{"kind":"create_note","path":"Archive/Child.md","text":""}`,
		rename + `{"kind":"move","path":"Extra.md","to":"Archive/Child.md"}`,
	} {
		if _, err := attempt(files); err != errPatch {
			t.Errorf("accepted a collision: %s (%v)", files, err)
		}
	}
	out, err := attempt(rename + `{"kind":"move","path":"Notes/Child.md","to":"Archive/Renamed.md"}`)
	if err != nil || len(out.Actions) != 2 || out.Actions[1].Entry.ID != "nested" {
		t.Fatal(out, err)
	}
}
