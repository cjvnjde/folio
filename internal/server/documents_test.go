package server

import (
	"encoding/json/v2"
	"net/url"
	"strings"
	"testing"

	"folio/internal/document/doctest"
	"folio/internal/vault"
)

const tinyGIF = "GIF89a\x02\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff,\x00\x00\x00\x00\x02\x00\x01\x00\x00\x02\x02D\x01\x00;"

// addFile puts a file into the vault that is too large for an upload here.
func (a *app) addFile(path string, data []byte) (id string) {
	a.t.Helper()
	op := a.stamp(vault.Operation{Kind: vault.OpKindAsset, EntityID: random(), Path: path})
	op.Data = data
	if _, err := a.store.Apply(op); err != nil {
		a.t.Fatal(err)
	}
	return op.EntityID
}

func TestADocumentIsShown(t *testing.T) {
	a := signedIn(t)
	view := func(path string, data []byte) (id string, view DocumentView) {
		t.Helper()
		id = a.addFile(path, data)
		if err := json.Unmarshal(a.call("GET", "/api/assets/"+id+"/document", "", 200).Body.Bytes(), &view); err != nil {
			t.Fatal(err)
		}
		return id, view
	}
	if _, book := view("Book.epub", doctest.EPUB("Heat")); book.Format != "epub" || book.Title != "Heat" || len(book.Parts) != 2 || strings.Contains(book.Parts[0].HTML, "evil") {
		t.Errorf("%+v", book)
	}
	if _, sheets := view("Data.xlsx", doctest.XLSX("Data")); len(sheets.Parts) == 0 || len(sheets.Parts[0].Rows) == 0 || sheets.Parts[0].Rows[0].Number == 0 {
		t.Errorf("%+v", sheets)
	}

	const drawing = `<w:document xmlns:w="w" xmlns:r="r"><w:body><w:p><w:r><w:drawing><blip r:embed="p"/></w:drawing></w:r></w:p></w:body></w:document>`
	id, _ := view("Plan.docx", doctest.Zip(map[string]string{
		"word/document.xml":            drawing,
		"word/_rels/document.xml.rels": `<Relationships><Relationship Id="p" Type="x/image" Target="media/a b.gif"/></Relationships>`,
		"word/media/a b.gif":           tinyGIF,
	}))
	picture := func(name string, want int) string {
		w := a.call("GET", "/api/assets/"+id+"/picture?name="+url.QueryEscape(name), "", want)
		if want == 200 && (w.Header().Get("Content-Type") != "image/gif" || !strings.Contains(w.Header().Get("Content-Security-Policy"), "sandbox")) {
			t.Errorf("%v", w.Header())
		}
		return w.Body.String()
	}
	if picture("word/media/a b.gif", 200) != tinyGIF {
		t.Error("another picture")
	}
	picture("word/document.xml", 404)
	picture("gone.png", 404)
	picture("", 404)
}

func TestADocumentThatCannotBeShown(t *testing.T) {
	a := signedIn(t)
	for path, c := range map[string]struct{ data, want string }{
		"Broken.docx": {"no archive", "damaged"},
		"Locked.xlsx": {"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1 and more", "password"},
		"Data.csv":    {"a,b", "this kind"},
	} {
		id := a.upload(path, c.data, 200).EntityID
		if body := a.call("GET", "/api/assets/"+id+"/document", "", 422).Body.String(); !strings.Contains(body, c.want) {
			t.Errorf("%s: %s", path, body)
		}
	}
	a.call("GET", "/api/assets/missing/document", "", 404)
	a.call("GET", "/api/assets/missing/picture?name=a", "", 404)
}
