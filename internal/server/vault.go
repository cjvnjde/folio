package server

import (
	"net/http"
	"strconv"

	"folio/internal/wire"
)

// A page of a note's history. The browser asks for the next one as the
// reader scrolls.
const historyPageSize = 30

func (s *Server) tree(w http.ResponseWriter, r *http.Request) {
	entries, cursor := s.store.Tree()
	wire.Write(w, http.StatusOK, Tree{Entries: entries, Cursor: cursor})
}

func (s *Server) file(w http.ResponseWriter, r *http.Request) {
	doc, err := s.store.Read(r.PathValue("id"))
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, doc)
}

func (s *Server) threads(w http.ResponseWriter, r *http.Request) {
	doc, err := s.store.Read(r.PathValue("id"))
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, doc.Threads)
}

// history lists a file's revisions, newest first, older than ?before.
func (s *Server) history(w http.ResponseWriter, r *http.Request) {
	var before int64
	if raw := r.URL.Query().Get("before"); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || n < 0 {
			wire.Fail(w, http.StatusBadRequest, "Invalid history cursor")
			return
		}
		before = n
	}
	revisions, err := s.store.HistoryPage(r.PathValue("id"), before, historyPageSize)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, revisions)
}

func (s *Server) links(w http.ResponseWriter, r *http.Request) {
	wire.Write(w, http.StatusOK, s.store.Links(r.PathValue("id")))
}

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	wire.Write(w, http.StatusOK, s.store.SearchContext(r.Context(), q.Get("q"), q.Get("folder")))
}

func (s *Server) tags(w http.ResponseWriter, r *http.Request) {
	wire.Write(w, http.StatusOK, s.store.Tags())
}

func (s *Server) tagged(w http.ResponseWriter, r *http.Request) {
	wire.Write(w, http.StatusOK, s.store.Tagged(r.PathValue("name")))
}
