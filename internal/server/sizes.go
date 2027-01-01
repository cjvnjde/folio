package server

import (
	"net/http"
	"strconv"

	"folio/internal/wire"
)

// Of an ID, a state name, or a block kind.
const longestID = 128

func (s *Server) blockSizes(w http.ResponseWriter, r *http.Request) {
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err != nil || after < 0 {
		wire.Fail(w, http.StatusBadRequest, "Invalid cursor")
		return
	}
	page, err := s.store.SizesAfter(after)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, page)
}

func (s *Server) changeSizes(w http.ResponseWriter, r *http.Request) {
	var in SizesChange
	if !wire.Read(w, r, &in, 4<<20) {
		return
	}
	for _, one := range in.Changes {
		if !one.Valid() {
			wire.Fail(w, http.StatusUnprocessableEntity, "Not a size")
			return
		}
	}
	if err := s.store.ChangeSizes(in.Changes); err != nil {
		problem(w, err)
		return
	}
	arrived := map[string][]string{}
	for _, one := range in.Changes {
		if one.Place != nil {
			arrived[one.Entry] = append(arrived[one.Entry], one.ID)
		}
	}
	if err := s.store.FindSizes(arrived); err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}
