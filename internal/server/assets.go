package server

import (
	"encoding/json/v2"
	"fmt"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"

	"folio/internal/vault"
	"folio/internal/wire"
)

// upload stores an attachment. The form has the operation as JSON in
// "operation" and the bytes in "file".
func (s *Server) upload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, s.cfg.UploadLimit+(1<<20))
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		wire.Fail(w, http.StatusRequestEntityTooLarge, "Invalid or oversized upload")
		return
	}
	defer r.MultipartForm.RemoveAll()
	var op vault.Operation
	if json.Unmarshal([]byte(r.FormValue("operation")), &op) != nil {
		wire.Fail(w, http.StatusBadRequest, "Missing operation")
		return
	}
	op.Kind = vault.OpKindAsset
	file, h, err := r.FormFile("file")
	if err != nil {
		wire.Fail(w, http.StatusBadRequest, "Missing file")
		return
	}
	defer file.Close()
	if h.Size > s.cfg.UploadLimit {
		wire.Fail(w, http.StatusRequestEntityTooLarge, "File too large")
		return
	}
	op.Data, err = io.ReadAll(file)
	if err != nil {
		wire.Fail(w, http.StatusBadRequest, "Incomplete upload")
		return
	}
	receipt, err := s.apply(r, op)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, receipt)
}

// inlineMedia lists what a browser may show in place. Every other
// attachment is a download, so a stored page or script never runs here.
var inlineMedia = map[string]string{".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".gif": "image/gif", ".png": "image/png", ".webp": "image/webp", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".ogv": "video/ogg"}

func (s *Server) asset(w http.ResponseWriter, r *http.Request) {
	f, entry, err := s.store.Asset(r.PathValue("id"))
	if err != nil {
		problem(w, err)
		return
	}
	defer f.Close()
	typ := inlineMedia[strings.ToLower(path.Ext(entry.Path))]
	disposition := "inline"
	if typ == "" || r.URL.Query().Has("download") {
		typ = "application/octet-stream"
		disposition = "attachment"
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": path.Base(entry.Path)}))
	w.Header().Set("ETag", fmt.Sprintf(`"%s"`, entry.Hash))
	http.ServeContent(w, r, entry.Path, time.Time{}, f)
}
