package server

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
)

// appFiles serves the built web app. The build packs every file that gets smaller by
// it and keeps only the packed ones, such as index.js.br and index.js.gz (see
// web/pack.ts). A browser gets what it can read without any work here. For anyone
// else, such as a script that checks the server, the file is unpacked.
type appFiles struct{ files fs.FS }

// The content codings, best first, and how the build names the files.
var codings = []struct{ name, suffix string }{{"br", ".br"}, {"gzip", ".gz"}}

func (a appFiles) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	switch name {
	case "":
		name = "index.html"
	case "index.html":
		// The page has one address.
		http.Redirect(w, r, "/", http.StatusMovedPermanently)
		return
	}
	h := w.Header()
	if typ := mime.TypeByExtension(path.Ext(name)); typ != "" && h.Get("Content-Type") == "" {
		h.Set("Content-Type", typ)
	}
	packed := false
	for _, coding := range codings {
		f, size := a.open(name + coding.suffix)
		if f == nil {
			continue
		}
		defer f.Close()
		packed = true
		if !accepts(r, coding.name) {
			continue
		}
		h.Set("Vary", "Accept-Encoding")
		h.Set("Content-Encoding", coding.name)
		// ServeContent only knows it for a file without a coding, and for a range.
		h.Set("Content-Length", strconv.FormatInt(size, 10))
		http.ServeContent(w, r, name, time.Time{}, f)
		return
	}
	if packed {
		h.Set("Vary", "Accept-Encoding")
		if content, err := a.unpack(name); err == nil {
			http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(content))
			return
		}
	}
	f, _ := a.open(name)
	if f == nil {
		// Nobody may remember that a file is missing: the next release can have it.
		h.Set("Cache-Control", "no-store")
		h.Del("Content-Type")
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	http.ServeContent(w, r, name, time.Time{}, f)
}

type file interface {
	io.ReadSeeker
	io.Closer
}

// open gives a file and its size, or nil when there is none.
func (a appFiles) open(name string) (file, int64) {
	f, err := a.files.Open(name)
	if err != nil {
		return nil, 0
	}
	info, err := f.Stat()
	content, seekable := f.(file)
	if err != nil || !info.Mode().IsRegular() || !seekable {
		f.Close()
		return nil, 0
	}
	return content, info.Size()
}

func (a appFiles) unpack(name string) ([]byte, error) {
	f, err := a.files.Open(name + ".gz")
	if err != nil {
		return nil, err
	}
	defer f.Close()
	content, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	return io.ReadAll(content)
}

// accepts tells whether whoever asks can read a content coding.
func accepts(r *http.Request, coding string) bool {
	others := false
	for _, header := range r.Header.Values("Accept-Encoding") {
		for part := range strings.SplitSeq(strings.ToLower(header), ",") {
			name, weight, _ := strings.Cut(strings.ReplaceAll(part, " ", ""), ";q=")
			wanted := weight == "" || strings.Trim(weight, "0.") != ""
			switch name {
			case coding:
				return wanted
			case "*":
				others = wanted
			}
		}
	}
	return others
}
