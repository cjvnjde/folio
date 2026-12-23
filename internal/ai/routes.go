// Package ai produces proposals against immutable editor snapshots. It has no
// access to the vault's mutation API.
//
// A request for a run goes through these files in order:
//
//   - runs.go starts it, streams its events and keeps them for a reconnect
//   - work.go checks the request and collects what the model may see and edit:
//     target.go the text to change, attachments.go the other files
//   - generate.go asks the model, runs the tools it calls and takes its answer
//   - tools.go lists the tools, which live beside the data they read
//   - canvas.go looks at drawings and changes them, with the help of the browser
//   - proposal.go and plan.go check the changes the model proposes
//   - history.go saves the turn
//
// provider*.go and completion.go speak the provider's protocol. wire.go has
// the JSON the browser exchanges with the routes below.
package ai

import "net/http"

// Register adds the assistant's routes to the browser API. Their JSON
// bodies are in wire.go.
//
// The service only reads the vault. What a run proposes comes back to the
// browser, which applies it as ordinary operations of its user.
func (s *Service) Register(mux *http.ServeMux) {
	// Settings → AI: models.go
	mux.HandleFunc("GET /api/ai/models", s.models)
	mux.HandleFunc("PUT /api/ai/models", s.putModels)

	// A prompt about a note runs in the background and streams its answer: runs.go
	mux.HandleFunc("POST /api/ai/runs", s.start)
	mux.HandleFunc("GET /api/ai/runs/{id}/events", s.events)
	mux.HandleFunc("PUT /api/ai/runs/{id}/canvas/{call}", s.canvas)
	mux.HandleFunc("DELETE /api/ai/runs/{id}", s.stop)

	// A note's chats, and what became of the changes a turn proposed: history.go
	mux.HandleFunc("GET /api/files/{id}/chat", s.chat)
	mux.HandleFunc("PUT /api/ai/runs/{id}/outcome", s.outcome)

	// Pictures: images.go and image_comment.go
	mux.HandleFunc("POST /api/ai/images", s.image)
	mux.HandleFunc("POST /api/ai/image-comment", s.imageComment)

	// Page icons: emoji.go
	mux.HandleFunc("POST /api/ai/emoji", s.emoji)
}
