package server

import (
	"log"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"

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
	revisions, err := s.store.History(r.PathValue("id"), before, historyPageSize)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, revisions)
}

func (s *Server) links(w http.ResponseWriter, r *http.Request) {
	wire.Write(w, http.StatusOK, s.store.Links(r.PathValue("id")))
}

// zip downloads a note with its files and the notes it links to.
func (s *Server) zip(w http.ResponseWriter, r *http.Request) {
	bundle, err := s.store.Bundle(r.PathValue("id"))
	if err != nil {
		problem(w, err)
		return
	}
	name := path.Base(bundle.Note.Path)
	name = strings.TrimSuffix(name, path.Ext(name)) + ".zip"
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	if err := bundle.Zip(w); err != nil {
		if r.Context().Err() == nil {
			log.Print("zip: ", err)
		}
		// Break off, so that the browser doesn't take half an archive for a whole one.
		panic(http.ErrAbortHandler)
	}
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
