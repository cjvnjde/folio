package server

import (
	"archive/zip"
	"bytes"
	"mime"
	"slices"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestEmptyVault(t *testing.T) {
	a := signedIn(t)
	// The browser iterates lists as they come: an empty one is [], never null.
	for route, want := range map[string]string{
		"/api/tree":                         `{"entries":[],"cursor":0}`,
		"/api/search?q=nothing":             `[]`,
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
