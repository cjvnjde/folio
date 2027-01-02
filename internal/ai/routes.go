// Package ai produces proposals against immutable editor snapshots. Nothing changes
// in the vault while a run works, except that a new picture is saved at once.
// saving.go has what happens to the other changes after that. A scheduled task may
// change only the page or folder that its owner agreed to: tasks.go says how.
//
// service.go has the Service, which all of this belongs to. A request for a run goes
// through these files in order:
//
//   - runs.go starts it, streams its events and keeps them for a reconnect
//   - journal.go saves each of its steps, so that it can go on after a restart
//   - work.go checks the request and collects what the model may see and edit:
//     target.go the text to change, attachments.go the other files, which
//     sections.go cuts into parts, and parts.go what the chat points at
//   - memory.go has what the owner wants in every chat, and what is remembered,
//     projects.go the project notes of the folders around the note, folder.go the
//     folder of a chat, and skills.go the skills that it can use. once.go sends
//     each of these only once in a chat
//   - earlier.go adds the chat before it, and compacts one that is too long
//   - generate.go asks the model until it answers, and policy.go instructs it.
//     talk.go has what the owner adds meanwhile, asking.go asks again after an
//     error, cut.go goes on with an answer that is too long for one request, and
//     room.go makes room in a long run. findings.go keeps what must not get lost by
//     that, and seen.go takes pictures out that the model has seen
//   - tools.go runs the tools that it calls. Most are those of internal/tools,
//     which MCP clients get too. received.go has the files that they return
//   - staged.go is the vault as these tools see it, with the changes so far
//   - changes.go keeps the changes for the browser, draft.go those of a text
//   - activity.go lists what the assistant did, and sources.go looks for the
//     quotes of the answer in what they come from. proofs.go does it for those that
//     it writes into notes
//   - history.go saves the turn, or attempts.go what was done for an answer that
//     failed or was stopped
//   - saving.go makes the changes when no browser takes them
//   - next.go starts the message that waited, or notices.go tells the owner
//
// Tools that only the assistant has are in files of their own: helpers.go sends out
// other models, plan.go shows the steps of long work, question.go asks the owner,
// recall.go looks up what was said in other chats, pictures.go makes pictures,
// layout.go changes the size of a block, app.go works the app, sandbox.go runs Python,
// and servers.go brings the tools of the MCP servers that the owner set up.
// canvas.go shows the model what the browser drew, and references.go asks about
// papers that a run did not see.
//
// A comment on a picture is image_comment.go with the marks of drawing.go, and a
// picture that is described in the page is new_picture.go.
//
// Beside the runs there are the list of chats in chats.go, scheduled tasks in tasks.go
// and task_*.go, dictation in voice.go, icons in emoji.go, suggested
// words in words.go, and pictures without a chat in images.go. context_controls.go
// compacts a chat when the owner asks for it, or goes on in a new one.
//
// The settings are in models.go, and those of the web and paper search in
// search_settings.go. connections.go knows the providers and MCP servers that are in
// use, and the owner changes them with provider_settings.go and server_settings.go.
//
// The search by meaning is in semantic_*.go: semantic_index.go has its tables and
// what the owner does with the index, semantic_files.go knows which files are in it,
// semantic_chunks.go cuts texts into parts, semantic_pass.go embeds what changed,
// and semantic_query.go answers a search. provider_embed.go has the vector helpers.
//
// provider.go says what a provider can do. protocol.go resolves each provider protocol,
// bifrost_hub.go routes all OpenAI, OpenRouter, Anthropic and Gemini calls through
// Bifrost, and bifrost_bridge.go runs Bifrost's outbound HTTP through Folio's hardened
// transport and call logger. The other provider_*.go files hold images, voice, search
// and catalog helpers. request.go sends direct HTTP requests and classifies errors.
// completion.go has a message to a model and its answer, stream.go holds streaming
// timeouts and limits, and assembly.go puts a streamed answer together. prices.go
// knows what the models cost.
//
// wire.go has the JSON that the browser exchanges with the routes below. errors.go has
// the errors that the owner reads, and keeps a panic from ending the server, and the
// package bell tells those who wait that something changed.
package ai

import "net/http"

// Register adds the assistant's routes to the browser API. Their JSON
// bodies are in wire.go.
//
// What a run proposes comes back to the browser, which applies it as ordinary
// operations of its user. The service itself writes only new pictures, what no
// browser took, and for scheduled tasks.
func (s *Service) Register(mux *http.ServeMux) {
	// Settings → AI: models.go, provider_settings.go and server_settings.go
	mux.HandleFunc("GET /api/ai/models", s.models)
	mux.HandleFunc("PUT /api/ai/models", s.putModels)
	mux.HandleFunc("POST /api/ai/providers", s.addProvider)
	mux.HandleFunc("POST /api/ai/providers/test", s.testProvider)
	mux.HandleFunc("PUT /api/ai/providers/{id}", s.updateProvider)
	mux.HandleFunc("DELETE /api/ai/providers/{id}", s.deleteProvider)
	mux.HandleFunc("POST /api/ai/servers", s.addServer)
	mux.HandleFunc("POST /api/ai/servers/test", s.testServer)
	mux.HandleFunc("PUT /api/ai/servers/{id}", s.updateServer)
	mux.HandleFunc("DELETE /api/ai/servers/{id}", s.deleteServer)
	mux.HandleFunc("GET /api/ai/search", s.getSearch)
	mux.HandleFunc("PUT /api/ai/search", s.putSearch)
	mux.HandleFunc("POST /api/ai/search/test", s.testSearch)
	mux.HandleFunc("GET /api/ai/search/estimate", s.getSearchEstimate)
	mux.HandleFunc("POST /api/ai/search/reindex", s.postSearchReindex)
	mux.HandleFunc("DELETE /api/ai/search/reindex", s.deleteSearchReindex)
	mux.HandleFunc("DELETE /api/ai/search/index", s.deleteSearchIndex)

	// What the assistant has of the owner for every message: memory.go
	mux.HandleFunc("GET /api/ai/personal", s.getPersonal)
	mux.HandleFunc("PUT /api/ai/personal", s.putPersonal)
	mux.HandleFunc("PUT /api/ai/memories/{id}", s.putMemory)
	mux.HandleFunc("DELETE /api/ai/memories/{id}", s.deleteMemory)

	// A prompt runs in the background and streams its answer: runs.go
	mux.HandleFunc("POST /api/ai/runs", s.start)
	mux.HandleFunc("GET /api/ai/runs", s.listRuns)
	// What runs do, for the browsers that follow them: following.go
	mux.HandleFunc("GET /api/ai/events", s.allEvents)
	mux.HandleFunc("GET /api/ai/runs/{id}/events", s.events)
	mux.HandleFunc("PUT /api/ai/runs/{id}/canvas/{call}", s.canvas)
	mux.HandleFunc("PUT /api/ai/runs/{id}/calls/{call}", s.allow)
	mux.HandleFunc("PUT /api/ai/runs/{id}/questions/{question}", s.answerQuestion)
	mux.HandleFunc("PUT /api/ai/runs/{id}/seen", s.see)
	// The message that waits for the answer: next.go
	mux.HandleFunc("PUT /api/ai/runs/{id}/next", s.keepNext)
	mux.HandleFunc("DELETE /api/ai/runs/{id}/next", s.dropNext)
	mux.HandleFunc("POST /api/ai/runs/{id}/messages", s.add)
	mux.HandleFunc("POST /api/ai/runs/{id}/continue", s.goOn)
	mux.HandleFunc("DELETE /api/ai/runs/{id}", s.stop)
	mux.HandleFunc("POST /api/ai/runs/{id}/changes", s.claim)

	// Automations that run by themselves: tasks.go, task_made.go and task_run.go
	mux.HandleFunc("GET /api/ai/tasks", s.listTasks)
	mux.HandleFunc("PUT /api/ai/tasks/{id}", s.switchTask)
	mux.HandleFunc("GET /api/ai/tasks/{id}/tools", s.taskTools)
	mux.HandleFunc("POST /api/ai/tasks/{id}/run", s.runNow)

	// All chats, and those without a note: chats.go and context_controls.go
	mux.HandleFunc("GET /api/ai/chats", s.listChats)
	mux.HandleFunc("GET /api/ai/chats/{id}", s.ownChat)
	mux.HandleFunc("PUT /api/ai/chats/{id}", s.renameChat)
	mux.HandleFunc("DELETE /api/ai/chats/{id}", s.deleteChat)
	mux.HandleFunc("POST /api/ai/chats/{id}/compact", s.compactChat)
	mux.HandleFunc("POST /api/ai/chats/{id}/handoff", s.handoffChat)

	// A note's chats, and what became of the changes a turn proposed: history.go
	mux.HandleFunc("GET /api/files/{id}/chat", s.chat)
	mux.HandleFunc("GET /api/files/{id}/chat/edits", s.chatEdits)
	mux.HandleFunc("GET /api/files/{id}/chat/activity", s.commentActivity)
	mux.HandleFunc("PUT /api/ai/runs/{id}/outcome", s.outcome)

	// Pictures: images.go and image_comment.go
	mux.HandleFunc("POST /api/ai/images", s.image)

	// The words of a recording: voice.go
	mux.HandleFunc("POST /api/ai/transcripts", s.transcribe)

	// The icons of the sites that answers cite: sources.go
	mux.HandleFunc("GET /api/ai/icons/{site}", s.icon)

	// Page icons: emoji.go
	mux.HandleFunc("POST /api/ai/emoji", s.emoji)

	// Suggested words: words.go
	mux.HandleFunc("POST /api/ai/words", s.nextWords)
}
