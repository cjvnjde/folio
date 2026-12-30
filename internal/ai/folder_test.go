package ai

import (
	"encoding/json/v2"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"folio/internal/vault"
)

func folderIDOf(t *testing.T, store *vault.Store, p string) string {
	t.Helper()
	tree, _ := store.Tree()
	for _, e := range tree {
		if e.Kind == vault.KindFolder && e.Path == p && !e.Deleted {
			return e.ID
		}
	}
	t.Fatalf("folder %q not found", p)
	return ""
}

func folderChatsOf(t *testing.T, mux http.Handler, id string) []Conversation {
	t.Helper()
	var list []Conversation
	if err := json.Unmarshal(call(t, mux, "GET", "/api/files/"+id+"/chat", nil, 200), &list); err != nil {
		t.Fatal(err)
	}
	return list
}

func TestFolderChatGetsProjectsAndIndexOnce(t *testing.T) {
	c := &ruleChat{answer: func(w http.ResponseWriter, _ *http.Request, _ providerInput) { sendChunks(w, "ok") }}
	c.Service, c.store, c.mux = fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if !in.sums() {
			c.seen = append(c.seen, in)
		}
		c.answer(w, r, in)
	})
	addNotes(t, c.store, map[string]string{
		"Project.md":                      "Be concise.",
		"Studies/Project.md":              "Cite sources.",
		"Studies/Thesis/Project.md":       "Write in German.",
		"Studies/Thesis/1 Still water.md": "---\ndescription: Morning calm measurements\n---\nText.\n",
		"Studies/Thesis/2 Sources.md":     "Papers.",
		"Studies/Thesis/Sub/Project.md":   "---\ndescription: Winter data notes\n---\nSub rules.",
		"Studies/Thesis/Sub/January.md":   "Log.",
		"Trips/Project.md":                "Only by train.",
	})
	thesis := folderIDOf(t, c.store, "Studies/Thesis")
	c.q = RunRequest{DocumentID: thesis, ConversationID: "folder-chat"}
	c.write("")

	in, _ := c.ask(t, "1")
	wantProjects := []project{
		{Path: "Project.md", Text: "Be concise."},
		{Path: "Studies/Project.md", Text: "Cite sources."},
		{Path: "Studies/Thesis/Project.md", Text: "Write in German."},
	}
	in.wants(t, "turn 1 rules", wantProjects, "", nil, "")
	if in.Folder != "Studies/Thesis" || in.AboutFolder != aboutFolder || in.Document != "" || in.Editable != nil {
		t.Fatalf("turn 1 folder header: %+v", in.input)
	}
	wantEntries := []folderEntry{
		{Path: "Studies/Thesis/1 Still water.md", Description: "Morning calm measurements"},
		{Path: "Studies/Thesis/2 Sources.md"},
		{Path: "Studies/Thesis/Sub", Kind: "folder", Description: "Winter data notes"},
		{Path: "Studies/Thesis/Sub/January.md"},
		{Path: "Studies/Thesis/Sub/Project.md", Description: "Winter data notes"},
	}
	if !reflect.DeepEqual(in.FolderEntries, wantEntries) {
		t.Fatalf("turn 1 entries:\ngot  %+v\nwant %+v", in.FolderEntries, wantEntries)
	}

	// Turn 2: unchanged folder and projects are omitted for prompt caching.
	in, all := c.ask(t, "2")
	in.wants(t, "turn 2 unchanged rules", nil, "", nil, "")
	if in.Folder != "Studies/Thesis" || in.AboutFolder != "" || len(in.FolderEntries) != 0 || in.AboutFolderEntries != "" {
		t.Errorf("turn 2 should omit unchanged folder context: %+v", in.sentFolder)
	}
	c.once(t, all, "Write in German.", "Morning calm measurements")
	for i, m := range c.seen[0].Messages {
		if !reflect.DeepEqual(m, c.seen[1].Messages[i]) {
			t.Errorf("prompt prefix changed at message %d", i)
		}
	}

	// Turn 3: adding a note and editing Project.md refreshes only what changed.
	addNotes(t, c.store, map[string]string{"Studies/Thesis/3 Conclusion.md": "---\ndescription: Final takeaways\n---\nDone."})
	edit(t, c.store, vault.SourceBrowser, "Studies-Thesis-Project-md", "Write in English.")
	in, _ = c.ask(t, "3")
	wantProjects[2].Text = "Write in English."
	in.wants(t, "turn 3 edited project", wantProjects, newProjects, nil, "")
	if in.AboutFolder != "" || in.AboutFolderEntries != newFolderEntries || len(in.FolderEntries) != 6 {
		t.Errorf("turn 3 updated entries: %+v", in.sentFolder)
	}

	// Turn 4: after compaction, both aboutFolder + entries + projects are sent again.
	if _, err := c.db.Exec(`UPDATE ai_turns SET summary='Earlier summary.' WHERE request_id='3'`); err != nil {
		t.Fatal(err)
	}
	in, _ = c.ask(t, "4")
	in.wants(t, "turn 4 after summary", wantProjects, "", nil, "")
	if in.AboutFolder != aboutFolder || len(in.FolderEntries) != 6 || in.AboutFolderEntries != "" {
		t.Errorf("turn 4 after summary: %+v", in.sentFolder)
	}
}

func TestFolderChatPicksUpNewAndRemovedProject(t *testing.T) {
	c := &ruleChat{answer: func(w http.ResponseWriter, _ *http.Request, _ providerInput) { sendChunks(w, "ok") }}
	c.Service, c.store, c.mux = fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		c.seen = append(c.seen, in)
		c.answer(w, r, in)
	})
	addNotes(t, c.store, map[string]string{"Trips/Norway/Packing.md": "Shell jacket."})
	norway := folderIDOf(t, c.store, "Trips/Norway")
	c.q = RunRequest{DocumentID: norway, ConversationID: "norway-chat"}
	c.write("")

	in, _ := c.ask(t, "1")
	in.wants(t, "plain folder has no projects", nil, "", nil, "")
	if in.Folder != "Trips/Norway" || len(in.FolderEntries) != 1 {
		t.Fatalf("turn 1: %+v", in.sentFolder)
	}

	// Adding Project.md makes the folder a project from the very next message.
	addNotes(t, c.store, map[string]string{"Trips/Norway/Project.md": "Travel by ferry."})
	in, _ = c.ask(t, "2")
	in.wants(t, "new project note", []project{{Path: "Trips/Norway/Project.md", Text: "Travel by ferry."}}, "", nil, "")

	// Removing Project.md clears the project rule cleanly.
	if _, err := c.store.Apply(vault.Operation{Kind: vault.OpKindTrash, OpID: "trash-proj", EntityID: "Trips-Norway-Project-md", BaseRevision: 1, DeviceID: "test", DeviceSequence: 1}); err != nil {
		t.Fatal(err)
	}
	in, _ = c.ask(t, "3")
	in.wants(t, "removed project note", nil, noProjects, nil, "")
}

func TestFolderChatBesideNotes(t *testing.T) {
	c := ruled(t)
	addNotes(t, c.store, map[string]string{
		"Other/Project.md": "Keep it casual.",
		"Other/Note.md":    "---\ninstructions: Use bullets.\n---\nSome text.\n",
	})
	thesis := folderIDOf(t, c.store, "Thesis")
	c.q = RunRequest{DocumentID: thesis, ConversationID: "folder-beside"}
	c.write("")

	// Turn 1: folder only.
	in, _ := c.ask(t, "1")
	in.wants(t, "folder only", germanProject, "", nil, "")
	if in.Document != "" || in.Folder != "Thesis" {
		t.Fatalf("turn 1: %+v", in.input)
	}

	// Turn 2: open a note outside the folder beside the folder chat.
	other := c.about(t, "Other/Note.md")
	in, _ = c.ask(t, "2")
	in.wantsPage(t, "note beside folder chat", part{Text: &other})
	wantBoth := []project{
		{Path: "Thesis/Project.md", Text: "Write in German."},
		{Path: "Other/Project.md", Text: "Keep it casual."},
	}
	in.wants(t, "both folder and open note projects", wantBoth, newProjects, &noteWords{Text: "Use bullets."}, "")
	if in.Folder != "Thesis" || in.Document != "Other/Note.md" {
		t.Errorf("turn 2: folder=%q doc=%q", in.Folder, in.Document)
	}

	// Turn 3: back to folder-only chat (note closed).
	c.q.PageID, c.q.BaseRevision = "", 0
	c.write("")
	in, _ = c.ask(t, "3")
	in.wants(t, "back to folder only", germanProject, newProjects, nil, noneInTheNote)
	if in.Document != "" || in.Editable != nil || in.Folder != "Thesis" {
		t.Errorf("turn 3: %+v", in.input)
	}
}

func TestFolderChatLifecycleAndFiltering(t *testing.T) {
	var last providerInput
	var thesis string
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		last = in
		if strings.Contains(in.Instruction, "Search") && len(in.Messages) == 2 {
			sendTool(w, "1", "search_chats", `{}`)
			return
		}
		if strings.Contains(in.Instruction, "Read link") && len(in.Messages) == 2 {
			// Model passes full folder chat URL to search_chats.
			sendTool(w, "1", "search_chats", `{"chat":"/chat/f1?folder=`+thesis+`"}`)
			return
		}
		sendChunks(w, "done")
	})
	addNotes(t, store, map[string]string{
		"Thesis/Project.md": "Write in German.",
		"Thesis/One.md":     "hello",
	})
	thesis = folderIDOf(t, store, "Thesis")

	// Create one folder chat, one note chat, and one standalone chat.
	if _, final := runEvents(t, mux, RunRequest{ID: "rf1", DocumentID: thesis, ConversationID: "f1", Hash: hashOf(""), Prompt: "Plan chapter 2"}); final.Error != "" {
		t.Fatal(final.Error)
	}
	eventually(t, "folder chat auto-title", func() bool {
		chats := folderChatsOf(t, mux, thesis)
		return len(chats) == 1 && chats[0].Title == "Name of Plan chapter 2"
	})
	if _, final := runEvents(t, mux, snapshot("rn1", "one two")); final.Error != "" {
		t.Fatal(final.Error)
	}
	if _, final := runEvents(t, mux, inOwnChat("ro1", "o1", "General topic")); final.Error != "" {
		t.Fatal(final.Error)
	}

	// Filter kinds cleanly: all, own, folder, note.
	all := chatsOf(t, mux, "")
	if len(all.Chats) != 3 {
		t.Fatalf("all chats: %+v", all.Chats)
	}
	folders := chatsOf(t, mux, "?kind=folder")
	if len(folders.Chats) != 1 || folders.Chats[0].ID != "f1" || !folders.Chats[0].Folder || folders.Chats[0].DocumentID != thesis {
		t.Fatalf("folder filter: %+v", folders.Chats)
	}
	notes := chatsOf(t, mux, "?kind=note")
	if len(notes.Chats) != 1 || notes.Chats[0].Folder || notes.Chats[0].DocumentID != "main" {
		t.Fatalf("note filter: %+v", notes.Chats)
	}
	own := chatsOf(t, mux, "?kind=own")
	if len(own.Chats) != 1 || own.Chats[0].ID != "o1" || own.Chats[0].Folder {
		t.Fatalf("own filter: %+v", own.Chats)
	}

	// Notices point to /chat/{id}?folder={folderId}.
	n := s.noticeOf(&work{RunRequest: RunRequest{DocumentID: thesis, ConversationID: "f1", Prompt: "Plan chapter 2"}})
	if n.Path != "/chat/f1?folder="+thesis || n.Title != "Name of Plan chapter 2" {
		t.Errorf("notice: %+v", n)
	}

	// search_chats lists folder path and reads /chat/ID?folder=FID links.
	if _, final := runEvents(t, mux, inOwnChat("rs1", "s1", "Search chats")); final.Error != "" {
		t.Fatal(final.Error)
	}
	if got := last.Messages[len(last.Messages)-1].Content; !strings.Contains(got, `"folder":"Thesis"`) {
		t.Errorf("search_chats should report folder path: %s", got)
	}
	if _, final := runEvents(t, mux, inOwnChat("rs2", "s2", "Read link @[Plan](/chat/f1?folder="+thesis+")")); final.Error != "" {
		t.Fatal(final.Error)
	}
	if got := last.Messages[len(last.Messages)-1].Content; !strings.Contains(got, "Plan chapter 2") {
		t.Errorf("search_chats should read folder chat URL: %s", got)
	}
	if last.AboutChats != aboutChatLinks {
		t.Errorf("folder chat link should trigger aboutChatLinks: got %q", last.AboutChats)
	}

	// Renaming the folder preserves its chats and updates the path sent on the next turn.
	if _, err := store.Apply(vault.Operation{Kind: vault.OpKindMove, OpID: "mv-folder", EntityID: thesis, Path: "Dissertation", BaseRevision: 1, DeviceID: "test", DeviceSequence: 1}); err != nil {
		t.Fatal(err)
	}
	if _, final := runEvents(t, mux, RunRequest{ID: "rf2", DocumentID: thesis, ConversationID: "f1", Hash: hashOf(""), Prompt: "Follow up"}); final.Error != "" {
		t.Fatal(final.Error)
	}
	if last.Folder != "Dissertation" {
		t.Errorf("renamed folder path: got %q, want Dissertation", last.Folder)
	}

	// Trashing the folder hides its chats and refuses new runs; restoring brings them back.
	if _, err := store.Apply(vault.Operation{Kind: vault.OpKindTrash, OpID: "tr-folder", EntityID: thesis, BaseRevision: 2, DeviceID: "test", DeviceSequence: 2}); err != nil {
		t.Fatal(err)
	}
	if got := chatsOf(t, mux, "?kind=folder").Chats; len(got) != 0 {
		t.Errorf("trashed folder chats still listed: %+v", got)
	}
	call(t, mux, "POST", "/api/ai/runs", RunRequest{ID: "rf3", DocumentID: thesis, ConversationID: "f1", Hash: hashOf(""), Prompt: "After trash"}, 409)
	call(t, mux, "GET", "/api/files/"+thesis+"/chat", nil, 404)

	if _, err := store.Apply(vault.Operation{Kind: vault.OpKindRestore, OpID: "rs-folder", EntityID: thesis, BaseRevision: 3, DeviceID: "test", DeviceSequence: 3}); err != nil {
		t.Fatal(err)
	}
	if got := chatsOf(t, mux, "?kind=folder").Chats; len(got) != 1 {
		t.Errorf("restored folder chat missing: %+v", got)
	}
	// Permanent purge cleans up folder chats via vault_purged.
	if _, err := store.Apply(vault.Operation{Kind: vault.OpKindTrash, OpID: "tr-folder-2", EntityID: thesis, BaseRevision: 4, DeviceID: "test", DeviceSequence: 4}); err != nil {
		t.Fatal(err)
	}
	if err := store.ClearTrash(); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := s.db.QueryRow(`SELECT count(*) FROM ai_turns WHERE conversation_id='f1'`).Scan(&count); err != nil || count != 0 {
		t.Errorf("purged folder chat turns left: %d (%v)", count, err)
	}
}

func TestFolderChatDefaultPlacementAndValidation(t *testing.T) {
	s, store, mux := fixture(t, nil)
	addNotes(t, store, map[string]string{"Studies/Thesis/One.md": "hello"})
	thesis := folderIDOf(t, store, "Studies/Thesis")

	w := prepared(t, s, RunRequest{ID: "place", DocumentID: thesis, ConversationID: "fc", Hash: hashOf(""), Prompt: "Make an image"})
	c, _ := w.callFor(t.Context())
	if got := c.Unused("Diagram", "png"); got != "Studies/Thesis/assets/Diagram.png" {
		t.Errorf("Unused in folder chat = %q, want Studies/Thesis/assets/Diagram.png", got)
	}
	if !slices.ContainsFunc(w.in.FolderEntries, func(e folderEntry) bool { return e.Path == "Studies/Thesis/One.md" }) {
		t.Errorf("folder index missing One.md: %+v", w.in.FolderEntries)
	}

	// Reject invalid note-only fields on a folder chat without an open note.
	for name, change := range map[string]func(*RunRequest){
		"text":      func(q *RunRequest) { q.Text, q.Hash = "hello", hashOf("hello") },
		"revision":  func(q *RunRequest) { q.BaseRevision = 1 },
		"selection": func(q *RunRequest) { q.Selection = &Selection{To: 1, Quote: "h"} },
		"passage":   func(q *RunRequest) { q.Passages = []Passage{{ID: 1, To: 1, Quote: "h"}} },
		"thread":    func(q *RunRequest) { q.ThreadID, q.ConversationID = "t1", "" },
		"picture":   func(q *RunRequest) { q.NewPicture, q.ConversationID = &NewPicture{From: 0, To: 0}, "" },
	} {
		q := RunRequest{ID: "bad-" + name, DocumentID: thesis, ConversationID: "fc", Hash: hashOf(""), Prompt: "Hi"}
		change(&q)
		call(t, mux, "POST", "/api/ai/runs", q, 400)
	}
}
