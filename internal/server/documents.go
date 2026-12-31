package server

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"folio/internal/document"
	"folio/internal/vault"
	"folio/internal/wire"
)

// documentView tells what is in an Office file or an e-book, for the page that shows it.
func (s *Server) documentView(w http.ResponseWriter, r *http.Request) {
	f, entry, err := s.store.Asset(r.PathValue("id"))
	if err != nil {
		problem(w, err)
		return
	}
	defer f.Close()
	if entry.Size > document.MaxBytes {
		documentFailed(w, document.ErrTooLarge)
		return
	}
	data, err := io.ReadAll(f)
	if err != nil {
		problem(w, err)
		return
	}
	view, err := document.Look(r.Context(), document.FormatOf(entry.Path), data)
	if err != nil {
		documentFailed(w, err)
		return
	}
	wire.Write(w, http.StatusOK, viewOf(view))
}

// documentPicture sends a picture of a document by its name there.
func (s *Server) documentPicture(w http.ResponseWriter, r *http.Request) {
	f, entry, err := s.store.Asset(r.PathValue("id"))
	if err != nil {
		problem(w, err)
		return
	}
	defer f.Close()
	name := r.URL.Query().Get("name")
	if !document.Supported(entry.Path) || name == "" {
		problem(w, vault.ErrNotFound)
		return
	}
	data, mediaType, err := document.ReadPicture(f, entry.Size, name)
	if err != nil {
		problem(w, vault.ErrNotFound)
		return
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Content-Type", mediaType)
	w.Header().Set("ETag", fmt.Sprintf(`"%s"`, entry.Hash))
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}

func documentFailed(w http.ResponseWriter, err error) {
	message := ""
	switch {
	case errors.Is(err, document.ErrLocked):
		message = "This file needs a password, so Folio can't show it."
	case errors.Is(err, document.ErrTooLarge):
		message = "This file is too large to show."
	case errors.Is(err, document.ErrBroken):
		message = "This file is damaged, so Folio can't show it."
	case errors.Is(err, document.ErrUnsupported):
		message = "Folio can't show files of this kind."
	default:
		problem(w, err)
		return
	}
	wire.Fail(w, http.StatusUnprocessableEntity, message)
}

func viewOf(view document.View) DocumentView {
	out := DocumentView{Format: string(view.Format), Title: view.Title, Parts: make([]DocumentPart, len(view.Parts))}
	for i, p := range view.Parts {
		part := DocumentPart{
			Name: p.Name, Level: p.Level, HTML: p.HTML, Notes: p.Notes, Hidden: p.Hidden, Columns: p.Columns, More: p.More,
		}
		for _, picture := range p.Pictures {
			part.Pictures = append(part.Pictures, DocumentPicture(picture))
		}
		for _, row := range p.Rows {
			part.Rows = append(part.Rows, SheetRow(row))
		}
		out.Parts[i] = part
	}
	return out
}
