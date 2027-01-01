package server

import (
	"net/http"
	"strconv"
	"time"

	"folio/internal/vault"
	"folio/internal/wire"
)

func validStateChange(one vault.StateChange) bool {
	return one.Name != "" && len(one.Name) <= longestID && len(one.Entry) <= longestID && one.Age >= 0 &&
		(one.Value == nil || *one.Value != "" && len(*one.Value) <= vault.LongestState)
}

func (s *Server) appState(w http.ResponseWriter, r *http.Request) {
	after := int64(vault.NoState)
	if query := r.URL.Query(); query.Has("after") {
		var err error
		if after, err = strconv.ParseInt(query.Get("after"), 10, 64); err != nil || after < 0 {
			wire.Fail(w, http.StatusBadRequest, "Invalid cursor")
			return
		}
	}
	page, err := s.store.StateAfter(after)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, page)
}

func (s *Server) changeState(w http.ResponseWriter, r *http.Request) {
	var in StateChanges
	if !wire.Read(w, r, &in, 4<<20) {
		return
	}
	for _, one := range in.Changes {
		if !validStateChange(one) {
			wire.Fail(w, http.StatusUnprocessableEntity, "Not a state of the app")
			return
		}
	}
	if err := s.store.ChangeState(deviceID(r), in.Changes, time.Now()); err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}
