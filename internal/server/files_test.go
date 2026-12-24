package server

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func gzipped(t *testing.T, text string) []byte {
	t.Helper()
	var out bytes.Buffer
	w := gzip.NewWriter(&out)
	if _, err := io.WriteString(w, text); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestPackedAppFiles(t *testing.T) {
	zipped := string(gzipped(t, "the whole script"))
	files := appFiles{fstest.MapFS{
		"index.html":        {Data: []byte("the app")},
		"assets/app.js.br":  {Data: []byte("as Brotli")},
		"assets/app.js.gz":  {Data: []byte(zipped)},
		"assets/small.js":   {Data: []byte("small")},
		"assets/page.mjs":   {Data: []byte("module")},
		"assets/folder/a.x": {Data: []byte("a")},
	}}
	for name, tc := range map[string]struct {
		path, accept, bytes string
		status              int
		body, coding, typ   string
	}{
		"best":                {"/assets/app.js", "gzip, deflate, br, zstd", "", 200, "as Brotli", "br", "text/javascript; charset=utf-8"},
		"over plain HTTP":     {"/assets/app.js", "gzip, deflate", "", 200, zipped, "gzip", "text/javascript; charset=utf-8"},
		"any":                 {"/assets/app.js", "*", "", 200, "as Brotli", "br", "text/javascript; charset=utf-8"},
		"refused":             {"/assets/app.js", "br;q=0, GZIP;q=0.5", "", 200, zipped, "gzip", "text/javascript; charset=utf-8"},
		"neither":             {"/assets/app.js", "identity", "", 200, "the whole script", "", "text/javascript; charset=utf-8"},
		"no word about it":    {"/assets/app.js", "", "", 200, "the whole script", "", "text/javascript; charset=utf-8"},
		"a part":              {"/assets/app.js", "", "bytes=4-8", 206, "whole", "", "text/javascript; charset=utf-8"},
		"a part of the bytes": {"/assets/app.js", "br", "bytes=3-", 206, "Brotli", "br", "text/javascript; charset=utf-8"},
		"no such part":        {"/assets/app.js", "br", "bytes=99-", 416, "invalid range: failed to overlap\n", "", "text/plain; charset=utf-8"},
		"not packed":          {"/assets/small.js", "br", "", 200, "small", "", "text/javascript; charset=utf-8"},
		"the page":            {"/", "br", "", 200, "the app", "", "text/html; charset=utf-8"},
		"missing":             {"/assets/old.js", "br", "", 404, "404 page not found\n", "", "text/plain; charset=utf-8"},
		"a folder":            {"/assets/folder", "br", "", 404, "404 page not found\n", "", "text/plain; charset=utf-8"},
	} {
		t.Run(name, func(t *testing.T) {
			r := httptest.NewRequest("GET", tc.path, nil)
			if tc.accept != "" {
				r.Header.Set("Accept-Encoding", tc.accept)
			}
			if tc.bytes != "" {
				r.Header.Set("Range", tc.bytes)
			}
			w := httptest.NewRecorder()
			w.Header().Set("Cache-Control", "immutable")
			files.ServeHTTP(w, r)
			h := w.Header()
			if w.Code != tc.status || w.Body.String() != tc.body || h.Get("Content-Encoding") != tc.coding || h.Get("Content-Type") != tc.typ {
				t.Errorf("%d %q %v", w.Code, w.Body, h)
			}
			// A cache between the two may not give the packed file to everyone.
			if varies := h.Get("Vary") == "Accept-Encoding"; varies != (tc.path == "/assets/app.js") {
				t.Errorf("Vary: %v", h)
			}
			// The next release can bring what is missing now.
			if h.Get("Cache-Control") == "immutable" && tc.status >= 400 {
				t.Errorf("a failure is kept: %v", h)
			}
		})
	}
}

func TestPackedAnswers(t *testing.T) {
	a := signedIn(t)
	for _, name := range []string{"One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"} {
		a.createNote(name+".md", "some text")
	}
	plain := a.call("GET", "/api/tree", "", 200)
	if h := plain.Header(); h.Get("Content-Encoding") != "" || plain.Body.Len() < 1400 {
		t.Fatalf("%d bytes, %v", plain.Body.Len(), h)
	}
	ask := func(path string, header ...string) *httptest.ResponseRecorder {
		r := a.request("GET", path, "")
		r.Header.Set("Accept-Encoding", "gzip, deflate, br")
		for _, name := range header {
			r.Header.Del(name)
		}
		return a.send(r, http.StatusOK)
	}
	packed := ask("/api/tree")
	if h := packed.Header(); h.Get("Content-Encoding") != "gzip" || h.Get("Vary") != "Accept-Encoding" || h.Get("Content-Type") != "application/json" {
		t.Fatalf("%v", h)
	}
	body, err := gzip.NewReader(packed.Body)
	if err != nil {
		t.Fatal(err)
	}
	if text, err := io.ReadAll(body); err != nil || string(text) != plain.Body.String() {
		t.Errorf("%v: %s", err, text)
	}
	// The length of a packed answer gives away what is in it. Another site can't send
	// the header, so it can't have one made.
	if h := ask("/api/tree", "X-Folio").Header(); h.Get("Content-Encoding") != "" {
		t.Errorf("packed for another site: %v", h)
	}
	if h := ask("/api/tags").Header(); h.Get("Content-Encoding") != "" {
		t.Errorf("packed a small answer: %v", h)
	}
	file := a.upload("Data.bin", string(bytes.Repeat([]byte("x"), 1024)), 200)
	if w := ask("/api/assets/" + file.EntityID); w.Header().Get("Content-Encoding") != "" || w.Body.Len() != 1024 {
		t.Errorf("packed an attachment: %v", w.Header())
	}
}
