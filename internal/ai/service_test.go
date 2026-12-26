package ai

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRequestBodiesAreBounded(t *testing.T) {
	_, _, mux := fixture(t, nil)
	for route, limit := range map[string]int{
		"POST /api/ai/runs":             maxRequestBytes,
		"POST /api/ai/images":           maxRequestBytes,
		"POST /api/ai/image-comment":    maxRequestBytes,
		"POST /api/ai/emoji":            4096,
		"PUT /api/ai/models":            256 << 10,
		"PUT /api/ai/runs/some/outcome": 256,
	} {
		method, path, _ := strings.Cut(route, " ")
		for body, want := range map[string]int{
			`{"unknown":1}`: http.StatusBadRequest,
			`{`:             http.StatusBadRequest,
			`{"` + strings.Repeat("a", limit) + `":1}`: http.StatusRequestEntityTooLarge,
		} {
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
			if w.Code != want || !strings.Contains(w.Body.String(), `"error"`) {
				t.Errorf("%s with %.12s: %d %s", route, body, w.Code, w.Body.String())
			}
		}
	}
}

func TestTooManyRequestsAtOnce(t *testing.T) {
	release := make(chan struct{})
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
		sendChunks(w, "done")
	})
	for i := range maxActive {
		call(t, mux, "POST", "/api/ai/runs", snapshot(fmt.Sprint("run-", i), "one two"), 200)
	}
	call(t, mux, "POST", "/api/ai/runs", snapshot("more", "one two"), 429)
	call(t, mux, "POST", "/api/ai/emoji", EmojiRequest{Query: "garden"}, 429)
	// Repeating a request that runs already is not a new one.
	call(t, mux, "POST", "/api/ai/runs", snapshot("run-3", "one two"), 200)
	close(release)
	for i := range maxActive {
		if _, e := runEvents(t, mux, snapshot(fmt.Sprint("run-", i), "one two")); e.Reply != "done" {
			t.Errorf("%d: %+v", i, e)
		}
	}
	call(t, mux, "POST", "/api/ai/runs", snapshot("more", "one two"), 200)
	s.Close()
	call(t, mux, "POST", "/api/ai/emoji", EmojiRequest{Query: "garden"}, 503)
}

func TestNothingWorksWithoutAProvider(t *testing.T) {
	_, store, _ := fixture(t, nil)
	s, err := New(Settings{Key: "synthetic", MaxCalls: 32, MaxOutput: 64 << 10}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)
	for _, route := range []string{"GET /api/ai/models", "PUT /api/ai/models", "POST /api/ai/runs", "POST /api/ai/images", "POST /api/ai/image-comment", "POST /api/ai/emoji"} {
		method, path, _ := strings.Cut(route, " ")
		call(t, mux, method, path, map[string]string{}, 503)
	}
}
