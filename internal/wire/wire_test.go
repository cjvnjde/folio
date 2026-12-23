package wire

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRead(t *testing.T) {
	for body, want := range map[string]int{
		`{"name":"a"}`:           http.StatusOK,
		`{"name":"a","other":1}`: http.StatusBadRequest,
		`{"name":`:               http.StatusBadRequest,
		``:                       http.StatusBadRequest,
		`{"name":"` + strings.Repeat("a", 100) + `"}`: http.StatusRequestEntityTooLarge,
	} {
		w := httptest.NewRecorder()
		var in struct {
			Name string `json:"name"`
		}
		if ok := Read(w, httptest.NewRequest("POST", "/", strings.NewReader(body)), &in, 64); ok != (want == http.StatusOK) || w.Code != want {
			t.Errorf("%.20s: %v, %d, want %d", body, ok, w.Code, want)
		}
	}
}
