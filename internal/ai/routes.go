// Package ai produces proposals against immutable editor snapshots. Nothing changes
// in the vault while a run works: saving.go has what happens to its changes after
// that. A scheduled task may change only the page or folder that its owner agreed
// to: tasks.go says how.
//
// A request for a run goes through these files in order:
//
//   - runs.go starts it, streams its events and keeps them for a reconnect
//   - journal.go saves each of its steps, so that it can go on after a restart
//   - work.go checks the request and collects what the model may see and edit:
//     target.go the text to change, attachments.go the other files
//   - earlier.go adds the chat before it, and compacts one that is too long
//   - generate.go asks the model until it answers, and policy.go instructs it
//     talk.go has what the owner adds meanwhile, asking.go asks again after an
//     error, and room.go makes room in a long run
//   - memory.go has what the owner wants in every chat, and what is remembered
//   - tools.go runs the tools that it calls. They are those of internal/tools,
//     which MCP clients get too
//   - servers.go does the same for the MCP servers that the owner set up
//   - recall.go looks up what was said in other chats
//   - sources.go looks for the quotes of the answer in what they come from
//   - staged.go is the vault as these tools see it, with the changes so far
//   - changes.go keeps the changes for the browser, draft.go those of a text
//   - history.go saves the turn, and chats.go lists the chats
//   - saving.go makes the changes when no browser takes them
//
// provider*.go and completion.go speak the provider's protocol, and prices.go knows
// what the models cost. wire.go has
// the JSON the browser exchanges with the routes below.
package ai

import "net/http"

// Register adds the assistant's routes to the browser API. Their JSON
// bodies are in wire.go.
//
// What a run proposes comes back to the browser, which applies it as ordinary
// operations of its user. The service itself writes only what no browser took, and
// for scheduled tasks.
func (s *Service) Register(mux *http.ServeMux) {
	// Settings → AI: models.go
	mux.HandleFunc("GET /api/ai/models", s.models)
	mux.HandleFunc("PUT /api/ai/models", s.putModels)

	// What the assistant has of the owner for every message: memory.go
	mux.HandleFunc("GET /api/ai/personal", s.getPersonal)
	mux.HandleFunc("PUT /api/ai/personal", s.putPersonal)
	mux.HandleFunc("PUT /api/ai/memories/{id}", s.putMemory)
	mux.HandleFunc("DELETE /api/ai/memories/{id}", s.deleteMemory)

	// A prompt runs in the background and streams its answer: runs.go
	mux.HandleFunc("POST /api/ai/runs", s.start)
	mux.HandleFunc("GET /api/ai/runs", s.listRuns)
	mux.HandleFunc("GET /api/ai/runs/{id}/events", s.events)
	mux.HandleFunc("PUT /api/ai/runs/{id}/canvas/{call}", s.canvas)
	mux.HandleFunc("PUT /api/ai/runs/{id}/calls/{call}", s.allow)
	mux.HandleFunc("PUT /api/ai/runs/{id}/seen", s.see)
	// The message that waits for the answer: next.go
	mux.HandleFunc("PUT /api/ai/runs/{id}/next", s.keepNext)
	mux.HandleFunc("DELETE /api/ai/runs/{id}/next", s.dropNext)
	mux.HandleFunc("POST /api/ai/runs/{id}/messages", s.add)
	mux.HandleFunc("POST /api/ai/runs/{id}/continue", s.goOn)
	mux.HandleFunc("DELETE /api/ai/runs/{id}", s.stop)
	mux.HandleFunc("POST /api/ai/runs/{id}/changes", s.claim)

	// Prompts that run by themselves: tasks.go, task_made.go and task_run.go
	mux.HandleFunc("GET /api/ai/tasks", s.listTasks)
	mux.HandleFunc("PUT /api/ai/tasks/{id}", s.switchTask)
	mux.HandleFunc("GET /api/ai/tasks/{id}/tools", s.taskTools)
	mux.HandleFunc("POST /api/ai/tasks/{id}/run", s.runNow)

	// All chats, and those without a note: chats.go
	mux.HandleFunc("GET /api/ai/chats", s.listChats)
	mux.HandleFunc("GET /api/ai/chats/{id}", s.ownChat)
	mux.HandleFunc("PUT /api/ai/chats/{id}", s.renameChat)
	mux.HandleFunc("DELETE /api/ai/chats/{id}", s.deleteChat)

	// A note's chats, and what became of the changes a turn proposed: history.go
	mux.HandleFunc("GET /api/files/{id}/chat", s.chat)
	mux.HandleFunc("GET /api/files/{id}/chat/edits", s.chatEdits)
	mux.HandleFunc("PUT /api/ai/runs/{id}/outcome", s.outcome)

	// Pictures: images.go and image_comment.go
	mux.HandleFunc("POST /api/ai/images", s.image)

	// The words of a recording: voice.go
	mux.HandleFunc("POST /api/ai/transcripts", s.transcribe)

	// The icons of the sites that answers cite: sources.go
	mux.HandleFunc("GET /api/ai/icons/{site}", s.icon)

	// Page icons: emoji.go
	mux.HandleFunc("POST /api/ai/emoji", s.emoji)
}
