package server

import (
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
)

func TestOnlySigningInWorksWithoutASession(t *testing.T) {
	a := newApp(t)
	routes := []string{"GET /api/unknown"}
	for _, name := range []string{"routes.go", "../ai/routes.go"} {
		source, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		found := regexp.MustCompile(`HandleFunc\("(.+?)"`).FindAllStringSubmatch(string(source), -1)
		if len(found) == 0 {
			t.Fatalf("%s has no routes", name)
		}
		for _, route := range found {
			routes = append(routes, route[1])
		}
	}
	for _, route := range routes {
		if route == "POST /api/session" {
			continue
		}
		method, path, _ := strings.Cut(route, " ")
		a.call(method, regexp.MustCompile(`{.+?}`).ReplaceAllString(path, "id"), `{}`, 401)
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
	if !strings.Contains(page, "script-src 'self' 'wasm-unsafe-eval';") || !strings.HasPrefix(embed, "sandbox allow-scripts; default-src 'none'") {
		t.Errorf("policies: %q, %q", page, embed)
	}
	// The workers that check the spelling and make a PDF run WebAssembly too, but reach no other site.
	for path, want := range map[string]bool{
		"/":                              true,
		"/assets/index-abc.js":           true,
		"/assets/spelling.worker-abc.js": false,
		"/assets/pdfMaker.worker-abc.js": false,
	} {
		policy := a.call("GET", path, "", 200).Header().Get("Content-Security-Policy")
		if !strings.Contains(policy, "script-src 'self' 'wasm-unsafe-eval';") || strings.Contains(policy, "https:") != want {
			t.Errorf("%s: %s", path, policy)
		}
	}
	a.call("GET", "/missing", "", http.StatusNotFound)
}

func TestDuplicateOriginRejected(t *testing.T) {
	a := newApp(t)
	req := httptest.NewRequest(http.MethodPost, "/api/words", strings.NewReader(`{"add":["ok"]}`))
	req.Header.Add("Origin", testOrigin)
	req.Header.Add("Origin", "https://evil.example")
	req.Header.Set("X-Folio", "1")
	w := httptest.NewRecorder()
	a.handler.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for duplicate Origin headers, got %d", w.Code)
	}
}
