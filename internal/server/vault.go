package server

import (
	"log"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"unicode/utf8"

	"folio/internal/offset"
	"folio/internal/vault"
	"folio/internal/wire"
)

// A page of a note's history. The browser asks for the next one as the
// reader scrolls.
const historyPageSize = 30

// An answer with many documents ends after this much text, so that a slow
// connection that breaks off has not lost much.
const documentsBytes = 1 << 20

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

// documents reads many notes at once: a device that keeps the whole vault would
// wait a round trip for each of them otherwise.
func (s *Server) documents(w http.ResponseWriter, r *http.Request) {
	var in DocumentsRequest
	if !wire.Read(w, r, &in, 64<<10) {
		return
	}
	if len(in.IDs) == 0 || len(in.IDs) > maxBatch {
		wire.Fail(w, http.StatusBadRequest, "Send 1–100 IDs")
		return
	}
	docs := make([]vault.Document, 0, len(in.IDs))
	size := 0
	for _, id := range in.IDs {
		if size >= documentsBytes {
			break
		}
		// What is gone by now is left out.
		if doc, err := s.store.Read(id); err == nil {
			docs = append(docs, doc)
			size += len(doc.Text)
		}
	}
	wire.Write(w, http.StatusOK, docs)
}

func (s *Server) threads(w http.ResponseWriter, r *http.Request) {
	doc, err := s.store.Read(r.PathValue("id"))
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, doc.Threads)
}

// history lists a file's revisions, newest first, older than ?before. With
// ?compact=1 a text is only what differs from the version above.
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
	// A browser with an older version of the app would take a part for the whole text,
	// and could restore it. So only one that knows better gets parts.
	if r.URL.Query().Get("compact") == "1" {
		wire.Write(w, http.StatusOK, compact(revisions))
		return
	}
	wire.Write(w, http.StatusOK, revisions)
}

// compact leaves out of each text what it shares with the one above it.
func compact(revisions []vault.Revision) []Version {
	out := make([]Version, len(revisions))
	above := ""
	for i, r := range revisions {
		text := r.Text
		start, end := shared(above, text)
		r.Text = text[start : len(text)-end]
		out[i] = Version{Revision: r, SharedStart: offset.UTF16(text[:start]), SharedEnd: offset.UTF16(text[len(text)-end:])}
		above = text
	}
	return out
}

// shared returns how many bytes two texts have in common at the start, and at the
// end of what is left. It doesn't split a character.
func shared(a, b string) (start, end int) {
	// Texts are long and alike: first in large steps, then in smaller ones.
	for step := 4096; step > 0; step /= 16 {
		for start+step <= min(len(a), len(b)) && a[start:start+step] == b[start:start+step] {
			start += step
		}
	}
	for start > 0 && (inside(a, start) || inside(b, start)) {
		start--
	}
	a, b = a[start:], b[start:]
	for step := 4096; step > 0; step /= 16 {
		for end+step <= min(len(a), len(b)) && a[len(a)-end-step:len(a)-end] == b[len(b)-end-step:len(b)-end] {
			end += step
		}
	}
	for end > 0 && (inside(a, len(a)-end) || inside(b, len(b)-end)) {
		end--
	}
	return start, end
}

// inside tells whether a position is between the bytes of one character.
func inside(text string, at int) bool {
	return at < len(text) && !utf8.RuneStart(text[at])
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

func (s *Server) semanticSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	// The settings tell of an error. The words were searched without it.
	hits, _ := s.store.SemanticSearch(r.Context(), q.Get("q"), q.Get("folder"))
	wire.Write(w, http.StatusOK, hits)
}

func (s *Server) tags(w http.ResponseWriter, r *http.Request) {
	wire.Write(w, http.StatusOK, s.store.Tags())
}

func (s *Server) tagged(w http.ResponseWriter, r *http.Request) {
	wire.Write(w, http.StatusOK, s.store.Tagged(r.PathValue("name")))
}
