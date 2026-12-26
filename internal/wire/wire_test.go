package wire

import (
	"bytes"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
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

// Half an answer with the status 200 would look like a broken connection.
func TestAnswerThatIsNoJSONIsAnError(t *testing.T) {
	var logged bytes.Buffer
	log.SetOutput(&logged)
	defer log.SetOutput(os.Stderr)
	for name, wrap := range map[string]func(http.ResponseWriter) http.ResponseWriter{
		"plain":  func(w http.ResponseWriter) http.ResponseWriter { return w },
		"packed": Packing,
	} {
		logged.Reset()
		w := httptest.NewRecorder()
		Write(wrap(w), http.StatusOK, Failure{Error: "M\xfcll"})
		if w.Code != http.StatusInternalServerError || w.Body.String() != `{"error":"Internal server error"}` {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
		if !strings.Contains(logged.String(), "UTF-8") {
			t.Errorf("%s: logged %q", name, &logged)
		}
	}
}
