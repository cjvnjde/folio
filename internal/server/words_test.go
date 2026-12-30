package server

import (
	"slices"
	"strings"
	"testing"
)

func TestOwnWords(t *testing.T) {
	a := newApp(t)
	a.call("GET", "/api/words", "", 401)
	a.signIn(false)
	is := func(want ...string) {
		t.Helper()
		if got := decode[Words](t, a.call("GET", "/api/words", "", 200)).Words; !slices.Equal(got, want) {
			t.Errorf("got %q, want %q", got, want)
		}
	}
	if body := a.call("GET", "/api/words", "", 200).Body.String(); body != `{"words":[]}` {
		t.Errorf("no words: %s", body)
	}
	// A browser that got no answer sends the same again.
	for range 2 {
		answer := decode[Words](t, a.call("POST", "/api/words", `{"add":["Folio","м'ята"]}`, 200))
		if !slices.Equal(answer.Words, []string{"Folio", "м'ята"}) {
			t.Errorf("after adding: %q", answer.Words)
		}
	}
	a.call("POST", "/api/words", `{"add":["zettel"],"remove":["Folio","unknown"]}`, 200)
	is("zettel", "м'ята")
	for _, word := range []string{"", "two words", " ", " hello ", "word\\n", strings.Repeat("я", 61)} {
		a.call("POST", "/api/words", `{"add":["fine","`+word+`"]}`, 422)
	}
	is("zettel", "м'ята")
}
