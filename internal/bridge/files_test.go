package bridge

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"io"
	"testing"

	"folio/internal/vault"
)

func TestPatchATextFile(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	upload := func(path, text string) string {
		t.Helper()
		out := call(t, editor, "upload_asset", uploadArgs{uploadMeta: uploadMeta{change: change{Key: path}, Path: path}, Data: base64.StdEncoding.EncodeToString([]byte(text))}, "")
		return out["id"].(string)
	}
	saved := func(id string) string {
		t.Helper()
		f, _, err := w.store.Asset(id)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		data, err := io.ReadAll(f)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	edit := func(old, text string) []fields { return []fields{{"expectedText": old, "replacement": text}} }

	id := upload("Shared/trails.csv", "\ufeffTrail;Km\r\nPeneda;12\r\nPico;9\r\n")
	args := changing(1, "km", fields{"id": id, "edits": edit("Peneda;12", "Peneda;13")})
	call(t, w.client(t, "reader"), "patch_note", args, "insufficient_scope")
	for range 2 {
		call(t, editor, "patch_note", args, "")
	}
	const want = "\ufeffTrail;Km\r\nPeneda;13\r\nPico;9\r\n"
	if text := saved(id); text != want {
		t.Fatalf("%q", text)
	}
	if e, _ := w.store.Lookup(id); e.Revision != 2 || e.Kind != vault.KindAsset || e.Size != int64(len(want)) {
		t.Fatalf("%+v", e)
	}
	call(t, editor, "patch_note", changing(1, "late", fields{"id": id, "edits": edit("Pico;9", "Pico;8")}), "stale_revision")
	// All of a call or nothing.
	call(t, editor, "patch_note", changing(2, "half", fields{"id": id, "edits": append(edit("Pico;9", "Pico;8"), edit("gone", "x")...)}), "text_mismatch")
	if text := saved(id); text != want {
		t.Fatalf("%q", text)
	}

	for path, file := range map[string]struct{ text, code string }{
		"Shared/a.zip":     {"x", "not_found"},
		"Shared/latin.txt": {"x \xe9", "unsupported"},
	} {
		call(t, editor, "patch_note", changing(1, "no "+path, fields{"id": upload(path, file.text), "edits": edit("x", "y")}), file.code)
	}
	hidden := w.entries["Shared2/hidden.md"]
	call(t, editor, "patch_note", changing(hidden.Revision, "hidden", fields{"id": hidden.ID, "edits": edit("secret", "x")}), "not_found")
}

func TestAnAgentWorksWithAZip(t *testing.T) {
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for _, one := range [][2]string{{"Trip 1a.md", "[costs](Trip%201a/costs.csv)"}, {"Trip 1a/costs.csv", "bus,12\n"}} {
		f, err := z.Create(one[0])
		if err == nil {
			_, err = f.Write([]byte(one[1]))
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	w := newWorkspace(t)
	editor, reader := w.client(t, "editor"), w.client(t, "reader")
	raw := base64.StdEncoding.EncodeToString(b.Bytes())
	file := call(t, editor, "upload_asset", uploadArgs{uploadMeta: uploadMeta{change: change{Key: "zip"}, Path: "Shared/Export.zip"}, Data: raw}, "")

	if list := call(t, reader, "read_asset", fields{"id": file["id"]}, ""); len(list["files"].([]any)) != 2 || list["dataBase64"] != nil {
		t.Error(list)
	}
	if out := call(t, reader, "read_asset", fields{"id": file["id"], "raw": true}, ""); out["dataBase64"] != raw {
		t.Error(out)
	}
	if note := call(t, reader, "read", fields{"id": "Shared/Export.zip/Trip 1a.md"}, ""); note["text"] != "[costs](Trip%201a/costs.csv)" {
		t.Error(note)
	}
	args := fields{"sourceId": "Shared/Export.zip/Trip 1a/costs.csv", "path": "Shared/assets/costs.csv", "expectedRevision": 0, "idempotencyKey": "costs"}
	call(t, reader, "duplicate_file", args, "insufficient_scope")
	copied := call(t, editor, "duplicate_file", args, "")
	if again := call(t, editor, "duplicate_file", args, ""); again["id"] != copied["id"] {
		t.Error("a retry made another copy")
	}
	if out := call(t, reader, "read_asset", fields{"id": copied["id"]}, ""); out["text"] != "bus,12\n" {
		t.Error(out)
	}
	args = fields{"sourceId": "Shared/Export.zip/Trip 1a.md", "path": "Shared/Trip.md", "expectedRevision": 0, "idempotencyKey": "trip"}
	if out := call(t, editor, "duplicate_file", args, ""); len(out["linksIntoZip"].([]any)) != 1 {
		t.Error(out)
	}
	args = fields{"sourceId": "Shared/Export.zip/Trip 1a.md", "path": "Shared2/Trip.md", "expectedRevision": 0, "idempotencyKey": "outside"}
	call(t, editor, "duplicate_file", args, "invalid_destination")
}
