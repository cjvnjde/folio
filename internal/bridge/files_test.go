package bridge

import (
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
