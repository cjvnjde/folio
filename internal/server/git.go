package server

import (
	"net/http"

	"folio/internal/wire"
)

func (s *Server) gitStatus(w http.ResponseWriter, r *http.Request) {
	wire.Write(w, http.StatusOK, s.git.Status())
}

// gitSync makes a checkpoint now and exchanges it with the remote.
func (s *Server) gitSync(w http.ResponseWriter, r *http.Request) {
	var in GitSyncRequest
	if !wire.Read(w, r, &in, 1024) {
		return
	}
	if err := s.git.Sync(r.Context(), in.Confirm); err != nil {
		wire.Fail(w, http.StatusConflict, "Checkpoint or remote sync failed. See Git status.")
		return
	}
	wire.Write(w, http.StatusOK, s.git.Status())
}
