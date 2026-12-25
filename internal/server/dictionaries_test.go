package server

import (
	"slices"
	"strings"
	"testing"
)

func TestDictionaries(t *testing.T) {
	a := newApp(t)
	a.call("GET", "/api/dictionaries", "", 401)
	a.signIn(false)
	if body := a.call("GET", "/api/dictionaries", "", 200).Body.String(); body != `[]` {
		t.Errorf("no dictionaries: %s", body)
	}
	add := func(body string) Dictionary {
		t.Helper()
		return decode[Dictionary](t, a.call("POST", "/api/dictionaries", body, 200))
	}
	is := func(want ...Dictionary) {
		t.Helper()
		if got := decode[[]Dictionary](t, a.call("GET", "/api/dictionaries", "", 200)); !slices.Equal(got, want) {
			t.Errorf("got %v, want %v", got, want)
		}
	}
	ukrainian := add(`{"name":" Ukrainian ","rules":"SET UTF-8","words":"1\nм'ята"}`)
	german := add(`{"name":"german","rules":"SET UTF-8","words":"1\nMinze"}`)
	is(german, ukrainian)
	files := decode[DictionaryFiles](t, a.call("GET", "/api/dictionaries/"+ukrainian.ID, "", 200))
	if want := (DictionaryFiles{Rules: "SET UTF-8", Words: "1\nм'ята"}); files != want {
		t.Errorf("got %q, want %q", files, want)
	}

	// The same files are the same dictionary, with the name that it got last.
	again := add(`{"name":"German","rules":"SET UTF-8","words":"1\nMinze"}`)
	if again.ID != german.ID {
		t.Errorf("another ID for the same files: %s, %s", again.ID, german.ID)
	}
	is(again, ukrainian)

	for _, body := range []string{
		`{"name":" ","rules":"a","words":"b"}`,
		`{"name":"` + strings.Repeat("я", 61) + `","rules":"a","words":"b"}`,
		`{"name":"No rules","rules":"","words":"b"}`,
		`{"name":"No words","rules":"a","words":""}`,
	} {
		a.call("POST", "/api/dictionaries", body, 422)
	}

	for range 2 {
		a.call("DELETE", "/api/dictionaries/"+german.ID, "", 200)
	}
	is(ukrainian)
	a.call("GET", "/api/dictionaries/"+german.ID, "", 404)
}
