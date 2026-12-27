package server

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"folio/internal/vault"
)

// uploadForm is the body of an upload and its content type.
func uploadForm(t *testing.T, op, data string) (body, contentType string) {
	t.Helper()
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	if err := form.WriteField("operation", op); err != nil {
		t.Fatal(err)
	}
	part, err := form.CreateFormFile("file", "upload")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write([]byte(data)); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.String(), form.FormDataContentType()
}

func (a *app) upload(path, data string, want int) vault.Operation {
	a.t.Helper()
	op := a.stamp(vault.Operation{Kind: vault.OpKindAsset, EntityID: random(), Path: path})
	body, contentType := uploadForm(a.t, encode(a.t, op), data)
	r := a.request("POST", "/api/assets", body)
	r.Header.Set("Content-Type", contentType)
	a.send(r, want)
	return op
}

func TestAttachmentsRunNothing(t *testing.T) {
	a := signedIn(t)
	drawing := a.upload("Drawing.svg", "<svg></svg>", 200)
	w := a.call("GET", "/api/assets/"+drawing.EntityID, "", 200)
	if !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment") || w.Body.String() != "<svg></svg>" {
		t.Errorf("unsafe SVG delivery: %v", w.Header())
	}
	// Browsers, above all Safari, only play a video that is served as one.
	for ext, typ := range map[string]string{".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".ogv": "video/ogg"} {
		video := a.upload("Clip"+ext, ext, 200)
		h := a.call("GET", "/api/assets/"+video.EntityID, "", 200).Header()
		if h.Get("Content-Type") != typ || !strings.HasPrefix(h.Get("Content-Disposition"), "inline") {
			t.Errorf("%s: %v", ext, h)
		}
		h = a.call("GET", "/api/assets/"+video.EntityID+"?download", "", 200).Header()
		if h.Get("Content-Type") != "application/octet-stream" || !strings.HasPrefix(h.Get("Content-Disposition"), "attachment") {
			t.Errorf("%s as a download: %v", ext, h)
		}
	}
	a.call("GET", "/api/assets/missing", "", 404)
}

func TestServesInPlaceWhatTheAppShows(t *testing.T) {
	const list = "../../web/src/vault/fileTypes.ts"
	source, err := os.ReadFile(list)
	if err != nil {
		t.Fatal(err)
	}
	patterns := regexp.MustCompile(`(image|video|audio)Path = /\\\.\((?:\?:)?(.+)\)\$/i`).
		FindAllStringSubmatch(strings.ReplaceAll(string(source), "jpe?g", "jpeg|jpg"), -1)
	if len(patterns) != 3 {
		t.Fatalf("%s has %d kinds of media", list, len(patterns))
	}
	shown := map[string]bool{}
	for _, p := range patterns {
		for ext := range strings.SplitSeq(p[2], "|") {
			shown["."+ext] = true
			if typ := inlineMedia["."+ext]; ext != "svg" && !strings.HasPrefix(typ, p[1]+"/") {
				t.Errorf("the app shows .%s as %s, and the server sends it as %q", ext, p[1], typ)
			}
		}
	}
	for ext := range inlineMedia {
		if !shown[ext] {
			t.Errorf("%s is not in %s", ext, list)
		}
	}
}

func TestOldVersionsAreServedLikeTheNewest(t *testing.T) {
	a := signedIn(t)
	picture := a.upload("Photo.png", "one", 200)
	next := a.stamp(vault.Operation{Kind: vault.OpKindAsset, EntityID: picture.EntityID, Path: picture.Path, BaseRevision: 1})
	body, contentType := uploadForm(t, encode(t, next), "second")
	r := a.request("POST", "/api/assets", body)
	r.Header.Set("Content-Type", contentType)
	a.send(r, 200)
	address := "/api/assets/" + picture.EntityID
	for query, want := range map[string]string{"": "second", "?revision=2": "second", "?revision=1": "one"} {
		w := a.call("GET", address+query, "", 200)
		if h := w.Header(); w.Body.String() != want || h.Get("Content-Type") != "image/png" || h.Get("Content-Security-Policy") == "" {
			t.Errorf("%q: %q %v", query, w.Body, h)
		}
	}
	if h := a.call("GET", address+"?revision=1&download=1", "", 200).Header(); !strings.HasPrefix(h.Get("Content-Disposition"), "attachment") {
		t.Errorf("%v", h)
	}
	a.call("GET", address+"?revision=3", "", 404)
	for _, wrong := range []string{"0", "-1", "one"} {
		a.call("GET", address+"?revision="+wrong, "", 400)
	}
}

func TestRefusedUploads(t *testing.T) {
	a := signedIn(t)
	a.upload("Big.bin", strings.Repeat("x", 1025), http.StatusRequestEntityTooLarge)
	whole, contentType := uploadForm(t, "{}", "x")
	huge, hugeType := uploadForm(t, "{}", strings.Repeat("x", 2<<20))
	unnamed, unnamedType := uploadForm(t, "", "x")
	for name, tc := range map[string]struct {
		body, contentType string
		want              int
	}{
		"no form":                 {"x", "text/plain", http.StatusBadRequest},
		"no operation":            {unnamed, unnamedType, http.StatusBadRequest},
		"form far over the limit": {huge, hugeType, http.StatusRequestEntityTooLarge},
		// The browser sends it again: the file itself is fine.
		"broken off": {whole[:len(whole)/2], contentType, http.StatusInternalServerError},
	} {
		t.Run(name, func(t *testing.T) {
			r := a.request("POST", "/api/assets", tc.body)
			r.Header.Set("Content-Type", tc.contentType)
			a.send(r, tc.want)
		})
	}
	if tree := decode[Tree](t, a.call("GET", "/api/tree", "", 200)); len(tree.Entries) != 0 {
		t.Fatalf("stored a refused upload: %+v", tree)
	}
}

// A file that was deleted for good is never taken again. The browser has to
// hear that, or it sends the whole file again with every sync.
func TestUploadForADeletedFileSaysThatItIsGone(t *testing.T) {
	a := signedIn(t)
	picture := a.upload("Photo.png", "one", 200)
	a.change(vault.Operation{Kind: vault.OpKindTrash, EntityID: picture.EntityID, BaseRevision: 1}, 200)
	a.call("DELETE", "/api/trash", "", 200)

	next := a.stamp(vault.Operation{Kind: vault.OpKindAsset, EntityID: picture.EntityID, Path: picture.Path, BaseRevision: 1})
	body, contentType := uploadForm(t, encode(t, next), "second")
	r := a.request("POST", "/api/assets", body)
	r.Header.Set("Content-Type", contentType)
	w := a.send(r, http.StatusConflict)
	if failed := decode[SyncFailure](t, w); failed.FailedOpID != next.OpID || !failed.Purged {
		t.Fatalf("%+v", failed)
	}
}

// The server gives up on slow requests, but a large file over a weak
// connection takes its time.
func TestSlowUploadOutlivesTheRequestTimeout(t *testing.T) {
	const timeout = 200 * time.Millisecond
	a := signedIn(t)
	server := httptest.NewUnstartedServer(a.handler)
	server.Config.ReadTimeout = timeout
	server.Start()
	defer server.Close()
	op := a.stamp(vault.Operation{Kind: vault.OpKindAsset, EntityID: random(), Path: "Clip.mp4"})
	body, contentType := uploadForm(t, encode(t, op), "video")
	sent, slowly := io.Pipe()
	go func() {
		io.WriteString(slowly, body[:len(body)/2])
		time.Sleep(2 * timeout)
		io.WriteString(slowly, body[len(body)/2:])
		slowly.Close()
	}()
	r, err := http.NewRequestWithContext(t.Context(), "POST", server.URL+"/api/assets", sent)
	if err != nil {
		t.Fatal(err)
	}
	r.Header = a.request("POST", "/api/assets", "").Header
	r.Header.Set("Content-Type", contentType)
	res, err := server.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("slow upload: %s", res.Status)
	}
}
