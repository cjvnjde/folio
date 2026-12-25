package server

import (
	"net/http"
	"strings"
	"testing"
)

func TestPrivateRoutesNeedASession(t *testing.T) {
	a := newApp(t)
	for _, route := range []string{
		"GET /api/session", "DELETE /api/session",
		"GET /api/tree", "GET /api/files/id", "GET /api/files/id/threads", "GET /api/files/id/history", "GET /api/files/id/links",
		"GET /api/search", "GET /api/tags", "GET /api/tags/x",
		"POST /api/sync", "POST /api/files/id/restore", "DELETE /api/trash", "GET /api/changes", "GET /api/events",
		"POST /api/assets", "GET /api/assets/id",
		"GET /api/git/status", "POST /api/git/sync",
		"GET /api/ai/models", "PUT /api/ai/models", "GET /api/ai/runs/id/events", "GET /api/files/id/chat",
		"GET /api/unknown",
	} {
		method, path, _ := strings.Cut(route, " ")
		a.call(method, path, `{}`, 401)
	}
}

func TestChangesComeFromTheAppItself(t *testing.T) {
	a := signedIn(t)
	for name, tc := range map[string]struct {
		header, value string
	}{
		"no custom header":     {"X-Folio", ""},
		"no origin":            {"Origin", ""},
		"an unknown origin":    {"Origin", "null"},
		"another site's page":  {"Origin", "https://other.example"},
		"the insecure address": {"Origin", "http://folio.example"},
	} {
		for _, route := range []string{"POST /api/session", "POST /api/sync", "PUT /api/ai/models", "DELETE /api/trash", "DELETE /api/session"} {
			t.Run(name+" "+route, func(t *testing.T) {
				method, path, _ := strings.Cut(route, " ")
				r := a.request(method, path, `{}`)
				r.Header.Set(tc.header, tc.value)
				if tc.value == "" {
					r.Header.Del(tc.header)
				}
				a.send(r, 403)
			})
		}
	}
	r := a.request("GET", "/api/tree", "")
	r.Header.Set("Origin", "https://other.example")
	a.send(r, 403)
	a.call("GET", "/api/tree", "", 200)
}

func TestAmbiguousPathsAreRefused(t *testing.T) {
	a := newApp(t)
	for _, path := range []string{"/api/files/a%2fb", "/api/files/a%5cb", "/api//tree", "/n/../api/tree", "/%00"} {
		a.call("GET", path, "", 400)
	}
}

func TestWebAppFiles(t *testing.T) {
	a := newApp(t)
	for path, want := range map[string]struct{ body, typ, cache string }{
		"/":                          {"the app", "text/html; charset=utf-8", "no-store"},
		"/n/some-note-4fz7ua":        {"the app", "text/html; charset=utf-8", "no-store"},
		"/chat/0b6f":                 {"the app", "text/html; charset=utf-8", "no-store"},
		"/embed.html":                {"an embedded page", "text/html; charset=utf-8", "no-store"},
		"/assets/index-abc.js":       {"script", "text/javascript; charset=utf-8", "public,max-age=31536000,immutable"},
		"/manifest.webmanifest":      {"{}", "application/manifest+json", "no-store"},
		"/manifest-dark.webmanifest": {"{}", "application/manifest+json", "no-store"},
	} {
		w := a.call("GET", path, "", 200)
		if h := w.Header(); w.Body.String() != want.body || h.Get("Content-Type") != want.typ || h.Get("Cache-Control") != want.cache {
			t.Errorf("%s: %q %v", path, w.Body, h)
		}
	}
	// Only the isolated document may run a note's scripts, and nothing but them.
	page := a.call("GET", "/n/note", "", 200).Header().Get("Content-Security-Policy")
	embed := a.call("GET", "/embed.html", "", 200).Header().Get("Content-Security-Policy")
	if !strings.Contains(page, "script-src 'self';") || !strings.HasPrefix(embed, "sandbox allow-scripts; default-src 'none'") {
		t.Errorf("policies: %q, %q", page, embed)
	}
	// Only the workers that check the spelling and make a PDF may run WebAssembly.
	for path, want := range map[string]bool{
		"/":                              false,
		"/assets/index-abc.js":           false,
		"/assets/spelling.worker-abc.js": true,
		"/assets/pdfMaker.worker-abc.js": true,
	} {
		h := a.call("GET", path, "", 200).Header()
		if got := strings.Contains(h.Get("Content-Security-Policy"), "'wasm-unsafe-eval'"); got != want {
			t.Errorf("%s: %v", path, h)
		}
	}
	a.call("GET", "/missing", "", http.StatusNotFound)
}
