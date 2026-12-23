package server

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"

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

func TestRefusedUploads(t *testing.T) {
	a := signedIn(t)
	a.upload("Big.bin", strings.Repeat("x", 1025), http.StatusRequestEntityTooLarge)
	whole, contentType := uploadForm(t, "{}", "x")
	unnamed, unnamedType := uploadForm(t, "", "x")
	for name, tc := range map[string]struct {
		body, contentType string
		want              int
	}{
		"no form":        {"x", "text/plain", http.StatusRequestEntityTooLarge},
		"half a request": {whole[:len(whole)/2], contentType, http.StatusRequestEntityTooLarge},
		"no operation":   {unnamed, unnamedType, http.StatusBadRequest},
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
