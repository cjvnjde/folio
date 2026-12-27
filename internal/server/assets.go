package server

import (
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"folio/internal/vault"
	"folio/internal/wire"
)

// uploadTime is how long one attachment may take to arrive. Other requests get
// two minutes (cmd/workspace), which is short for a video on a weak connection.
const uploadTime = time.Hour

// upload stores an attachment. The form has the operation as JSON in
// "operation" and the bytes in "file".
func (s *Server) upload(w http.ResponseWriter, r *http.Request) {
	http.NewResponseController(w).SetReadDeadline(time.Now().Add(uploadTime))
	r.Body = http.MaxBytesReader(w, r.Body, s.cfg.UploadLimit+(1<<20))
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		uploadFailed(w, err)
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
		uploadFailed(w, err)
		return
	}
	receipt, err := s.apply(r, op)
	if err != nil {
		// Like a batch of changes: the browser stops sending a file that is gone for good.
		status, message := problemDetails(err)
		s.syncFailed(w, status, message, op, nil)
		return
	}
	wire.Write(w, http.StatusOK, receipt)
}

// uploadFailed answers an upload that could not be read. The browser sets a file
// aside for the owner after a 400 or 413, and sends it again after a 500.
func uploadFailed(w http.ResponseWriter, err error) {
	_, large := errors.AsType[*http.MaxBytesError](err)
	switch {
	case large:
		wire.Fail(w, http.StatusRequestEntityTooLarge, "File too large")
	case errors.Is(err, http.ErrNotMultipart), errors.Is(err, http.ErrMissingBoundary):
		wire.Fail(w, http.StatusBadRequest, "Invalid upload")
	default:
		// It broke off or took too long, or the temporary disk is full.
		log.Print("upload: ", err)
		wire.Fail(w, http.StatusInternalServerError, "The upload did not arrive completely. Try again.")
	}
}

// inlineMedia lists what a browser may show in place: the pictures, sounds and
// videos of web/src/vault/fileTypes.ts, except SVG. Every other attachment is a
// download, so a stored page or script never runs here.
var inlineMedia = map[string]string{
	".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".gif": "image/gif", ".png": "image/png", ".webp": "image/webp", ".avif": "image/avif",
	".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac",
	".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".ogv": "video/ogg",
}

// asset sends an attachment, or with ?revision what it was in one of its versions.
func (s *Server) asset(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	open := func() (vault.Content, vault.Entry, error) { return s.store.Asset(id) }
	if raw := r.URL.Query().Get("revision"); raw != "" {
		revision, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || revision < 1 {
			wire.Fail(w, http.StatusBadRequest, "Invalid revision")
			return
		}
		open = func() (vault.Content, vault.Entry, error) { return s.store.AssetVersion(id, revision) }
	}
	f, entry, err := open()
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
