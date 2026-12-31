package server

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"mime"
	"reflect"
	"slices"
	"strings"
	"testing"
	"unicode/utf16"
	"unicode/utf8"

	"folio/internal/vault"
)

func TestEmptyVault(t *testing.T) {
	a := signedIn(t)
	// The browser iterates lists as they come: an empty one is [], never null.
	for route, want := range map[string]string{
		"/api/tree":                         `{"entries":[],"cursor":0}`,
		"/api/search?q=nothing":             `[]`,
		"/api/search/semantic?q=nothing":    `[]`,
		"/api/tags":                         `[]`,
		"/api/tags/none":                    `[]`,
		"/api/files/" + random() + "/links": `{"inbound":[],"outbound":[]}`,
	} {
		if got := strings.TrimSpace(a.call("GET", route, "", 200).Body.String()); got != want {
			t.Errorf("%s: got %s want %s", route, got, want)
		}
	}
}

func TestReadingANote(t *testing.T) {
	a := signedIn(t)
	const text = "# Test\r\n\r\nEmoji: 🌱 #été/a \r\n"
	note := a.createNote("Draft.md", text)
	if doc := decode[vault.Document](t, a.call("GET", "/api/files/"+note.ID, "", 200)); doc.Text != text || doc.Revision != 1 {
		t.Errorf("note bytes or revision changed: %+v", doc)
	}
	if tags := decode[[]vault.Tag](t, a.call("GET", "/api/tags", "", 200)); len(tags) != 1 || tags[0].Name != "été/a" {
		t.Errorf("tags: %+v", tags)
	}
	if hits := decode[[]vault.Hit](t, a.call("GET", "/api/tags/%C3%A9t%C3%A9/a", "", 200)); len(hits) != 1 || hits[0].ID != note.ID {
		t.Errorf("tagged notes: %+v", hits)
	}
	if hits := decode[[]vault.Hit](t, a.call("GET", "/api/search?q=emoji", "", 200)); len(hits) != 1 || hits[0].ID != note.ID {
		t.Errorf("search: %+v", hits)
	}
	if threads := decode[[]vault.Thread](t, a.call("GET", "/api/files/"+note.ID+"/threads", "", 200)); len(threads) != 0 {
		t.Errorf("threads: %+v", threads)
	}
	a.call("GET", "/api/files/missing", "", 404)
	a.call("GET", "/api/files/missing/threads", "", 404)

	// /api/search/semantic stays independent of lexical /api/search.
	a.store.SetSemanticSearch(func(_ context.Context, query, _ string) ([]vault.Hit, error) {
		if query == "plants" {
			return []vault.Hit{{ID: note.ID, Path: note.Path, Excerpt: "Emoji: 🌱", Semantic: true}}, nil
		}
		return nil, errors.New("the provider is away")
	})
	if lex := decode[[]vault.Hit](t, a.call("GET", "/api/search?q=plants", "", 200)); len(lex) != 0 {
		t.Errorf("lexical search should not run semantic: %+v", lex)
	}
	if sem := decode[[]vault.Hit](t, a.call("GET", "/api/search/semantic?q=plants", "", 200)); len(sem) != 1 || sem[0].ID != note.ID || !sem[0].Semantic {
		t.Errorf("semantic search: %+v", sem)
	}
	// Without its provider, the search for meaning finds nothing. The words were searched already.
	if sem := decode[[]vault.Hit](t, a.call("GET", "/api/search/semantic?q=animals", "", 200)); sem == nil || len(sem) != 0 {
		t.Errorf("semantic search that failed: %+v", sem)
	}
}

func TestReadingManyNotes(t *testing.T) {
	a := signedIn(t)
	long := strings.Repeat("a", documentsBytes/2)
	one, two, three := a.createNote("1.md", long), a.createNote("2.md", long), a.createNote("3.md", "three")
	read := func(ids ...string) (found []string) {
		body := `{"ids":["` + strings.Join(ids, `","`) + `"]}`
		for _, doc := range decode[[]vault.Document](t, a.call("POST", "/api/documents", body, 200)) {
			found = append(found, doc.ID)
		}
		return found
	}
	// In the order of the request, without what is gone.
	if got := read(three.ID, random(), one.ID); !slices.Equal(got, []string{three.ID, one.ID}) {
		t.Errorf("read %v", got)
	}
	// It ends once there is enough text. The browser asks again for the rest.
	if got := read(one.ID, two.ID, three.ID); !slices.Equal(got, []string{one.ID, two.ID}) {
		t.Errorf("read %v", got)
	}
	if got := a.call("POST", "/api/documents", `{"ids":["missing"]}`, 200).Body.String(); strings.TrimSpace(got) != "[]" {
		t.Errorf("nothing found: %s", got)
	}
	a.call("POST", "/api/documents", `{"ids":[]}`, 400)
	a.call("POST", "/api/documents", `{"ids":["`+strings.Repeat(`a","`, maxBatch)+`a"]}`, 400)
}

func TestDownloadingANoteAsZip(t *testing.T) {
	a := signedIn(t)
	a.upload("assets/Plan.png", "picture", 200)
	note := a.createNote("Work/Café 1.2.md", "![](../assets/Plan.png)")
	w := a.call("GET", "/api/files/"+note.ID+"/zip", "", 200)
	disposition, params, err := mime.ParseMediaType(w.Header().Get("Content-Disposition"))
	if err != nil || disposition != "attachment" || params["filename"] != "Café 1.2.zip" {
		t.Errorf("disposition: %s %v %v", disposition, params, err)
	}
	archive, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if len(archive.File) != 2 || archive.File[0].Name != "Work/Café 1.2.md" || archive.File[1].Name != "assets/Plan.png" {
		t.Errorf("files: %+v", archive.File)
	}
	a.call("GET", "/api/files/missing/zip", "", 404)
}

func TestHistoryPages(t *testing.T) {
	a := signedIn(t)
	note := a.createNote("Draft.md", "0")
	for i := range historyPageSize {
		w := a.change(vault.Operation{Kind: vault.OpKindEdit, EntityID: note.ID, BaseRevision: note.Revision, Text: strings.Repeat("x", i+1)}, 200)
		note = decode[Page](t, w).Receipts[0]
	}
	first := decode[[]vault.Revision](t, a.call("GET", "/api/files/"+note.ID+"/history", "", 200))
	if len(first) != historyPageSize || first[0].Revision != note.Revision {
		t.Fatalf("first page: %d revisions from %d", len(first), first[0].Revision)
	}
	last := decode[[]vault.Revision](t, a.call("GET", "/api/files/"+note.ID+"/history?before=2", "", 200))
	if len(last) != 1 || last[0].Text != "0" {
		t.Fatalf("last page: %+v", last)
	}
	a.call("GET", "/api/files/"+note.ID+"/history?before=x", "", 400)
}

func TestCompactHistory(t *testing.T) {
	a := signedIn(t)
	texts := []string{
		"", "Tea 🍵 and cake\r\n", "Tea 🍶 and cake\r\n", "Tea 🍶 and cake\r\nCafé", "Tea 🍶 and cake\r\nCafè", "Café", "Caf©", "aaa", "aaaa", "aa", "",
		strings.Repeat("A long line.\n", 1000), strings.Repeat("A long line.\n", 700) + "Changed.\n" + strings.Repeat("A long line.\n", 300),
	}
	note := a.createNote("Draft.md", texts[0])
	change := func(op vault.Operation) {
		op.EntityID, op.BaseRevision = note.ID, note.Revision
		note = decode[Page](t, a.change(op, 200)).Receipts[0]
	}
	for _, text := range texts[1:] {
		change(vault.Operation{Kind: vault.OpKindEdit, Text: text})
	}
	change(vault.Operation{Kind: vault.OpKindMove, Path: "Moved.md"})

	full := decode[[]vault.Revision](t, a.call("GET", "/api/files/"+note.ID+"/history", "", 200))
	w := a.call("GET", "/api/files/"+note.ID+"/history?compact=1", "", 200)
	if w.Body.Len() > 25_000 {
		t.Errorf("the long text was sent more than once: %d bytes", w.Body.Len())
	}
	versions := decode[[]Version](t, w)
	if len(versions) != len(texts)+1 || len(full) != len(versions) {
		t.Fatalf("got %d compact and %d full versions of %d", len(versions), len(full), len(texts)+1)
	}
	var above []uint16
	for i, v := range versions {
		if !utf8.ValidString(v.Text) || strings.ContainsRune(v.Text, utf8.RuneError) {
			t.Errorf("v%d splits a character: %q", v.Revision.Revision, v.Text)
		}
		whole := slices.Concat(above[:v.SharedStart], utf16.Encode([]rune(v.Text)), above[len(above)-v.SharedEnd:])
		if v.Text = string(utf16.Decode(whole)); !reflect.DeepEqual(v.Revision, full[i]) {
			t.Errorf("got %+v, want %+v", v.Revision, full[i])
		}
		above = whole
	}
}
