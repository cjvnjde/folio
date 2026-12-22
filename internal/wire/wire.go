// Package wire is the JSON that the server and the browser exchange: how a
// response is written and the bodies every route shares.
//
// The other bodies live with the code that fills them in:
//
//   - internal/vault/types.go: notes, folders, attachments, operations
//   - internal/server/wire.go: sessions, sync and the other browser routes
//   - internal/ai/wire.go: the assistant
package wire

import (
	"encoding/json/v2"
	"net/http"
)

// Failure is the body of every error response.
type Failure struct {
	// Error is a message the browser can show as it is.
	Error string `json:"error"`
}

// Ack is the body of a successful request that has nothing else to say.
type Ack struct {
	OK bool `json:"ok" tstype:"true"`
}

// Write sends v as the JSON body of a response.
func Write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.MarshalWrite(w, v)
}

// Fail sends an error response.
func Fail(w http.ResponseWriter, status int, message string) {
	Write(w, status, Failure{Error: message})
}
