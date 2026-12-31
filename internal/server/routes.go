package server

import "net/http"

// routes lists every route of the browser API. contributing/api.md describes them
// for people; keep the two in step.
//
// A route in open answers anyone who can reach the server. A route in
// private runs only with a live session, and its handler can call deviceID.
func (s *Server) routes() (open, private *http.ServeMux) {
	open, private = http.NewServeMux(), http.NewServeMux()

	// Signing in and out: session.go
	open.HandleFunc("POST /api/session", s.login)
	private.HandleFunc("GET /api/session", s.session)
	private.HandleFunc("DELETE /api/session", s.logout)

	// Reading the vault: vault.go
	private.HandleFunc("GET /api/tree", s.tree)
	private.HandleFunc("GET /api/files/{id}", s.file)
	private.HandleFunc("POST /api/documents", s.documents)
	private.HandleFunc("GET /api/files/{id}/threads", s.threads)
	private.HandleFunc("GET /api/files/{id}/history", s.history)
	private.HandleFunc("GET /api/files/{id}/links", s.links)
	private.HandleFunc("GET /api/files/{id}/zip", s.zip)
	private.HandleFunc("GET /api/search", s.search)
	private.HandleFunc("GET /api/search/semantic", s.semanticSearch)
	private.HandleFunc("GET /api/tags", s.tags)
	private.HandleFunc("GET /api/tags/{name...}", s.tagged)

	// Changing the vault and following its changes: sync.go
	private.HandleFunc("POST /api/sync", s.sync)
	private.HandleFunc("POST /api/files/{id}/restore", s.restore)
	private.HandleFunc("DELETE /api/trash", s.clearTrash)
	private.HandleFunc("GET /api/changes", s.changes)
	private.HandleFunc("GET /api/events", s.events)
	private.HandleFunc("PUT /api/canvas/{call}", s.drawn)

	// Attachments: assets.go
	private.HandleFunc("POST /api/assets", s.upload)
	private.HandleFunc("GET /api/assets/{id}", s.asset)

	// What is in Office files and e-books: documents.go
	private.HandleFunc("GET /api/assets/{id}/document", s.documentView)
	private.HandleFunc("GET /api/assets/{id}/picture", s.documentPicture)

	// How large the owner made the blocks of notes: sizes.go
	private.HandleFunc("GET /api/sizes", s.blockSizes)
	private.HandleFunc("POST /api/sizes", s.changeSizes)

	// What is collapsed in them: folds.go
	private.HandleFunc("GET /api/folds", s.folds)
	private.HandleFunc("POST /api/folds", s.changeFolds)

	// How the owner left the app, for the next device: state.go
	private.HandleFunc("GET /api/state", s.appState)
	private.HandleFunc("POST /api/state", s.changeState)

	// The owner's own words for the spell check: words.go
	private.HandleFunc("GET /api/words", s.ownWords)
	private.HandleFunc("POST /api/words", s.changeWords)

	// The dictionaries that the owner uploaded for it: dictionaries.go
	private.HandleFunc("GET /api/dictionaries", s.listDictionaries)
	private.HandleFunc("POST /api/dictionaries", s.addDictionary)
	private.HandleFunc("GET /api/dictionaries/{id}", s.dictionary)
	private.HandleFunc("DELETE /api/dictionaries/{id}", s.removeDictionary)

	// Notices of the assistant for this device: push.go
	private.HandleFunc("GET /api/push", s.pushKey)
	private.HandleFunc("PUT /api/push", s.addPush)
	private.HandleFunc("DELETE /api/push", s.removePush)

	// Git checkpoints: git.go
	private.HandleFunc("GET /api/git/status", s.gitStatus)
	private.HandleFunc("POST /api/git/sync", s.gitSync)

	// The assistant, under /api/ai, and a note's chats: internal/ai/routes.go
	s.ai.Register(private)
	return open, private
}
