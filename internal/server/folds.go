package server

import (
	"net/http"
	"strconv"

	"folio/internal/vault"
	"folio/internal/wire"
)

// What is collapsed in notes is the same on all devices. The vault keeps it, because the
// assistant and agents can change it too: internal/vault/folds.go. The browser finds the
// sections, see web/src/sync/folds.ts.

func (s *Server) folds(w http.ResponseWriter, r *http.Request) {
	after := int64(vault.NoFolds)
	if query := r.URL.Query(); query.Has("after") {
		var err error
		if after, err = strconv.ParseInt(query.Get("after"), 10, 64); err != nil || after < 0 {
			wire.Fail(w, http.StatusBadRequest, "Invalid cursor")
			return
		}
	}
	page, err := s.store.FoldsAfter(after)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, page)
}

func (s *Server) changeFolds(w http.ResponseWriter, r *http.Request) {
	var in FoldsChange
	if !wire.Read(w, r, &in, 1<<20) {
		return
	}
	named := func(text string) bool { return text != "" && len(text) <= longestID }
	for _, one := range in.Changes {
		if !named(one.Entry) || !named(one.Section) {
			wire.Fail(w, http.StatusUnprocessableEntity, "Not a section")
			return
		}
	}
	if err := s.store.ChangeFolds(in.Changes); err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}
