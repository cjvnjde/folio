package bridge

import (
	"encoding/base64"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// An agent writes "ü" as one letter. Files from a Mac have a "u" with a separate mark.
func TestAgentsWithEitherFormOfAnAccent(t *testing.T) {
	for _, names := range [][2]string{{"U\u0308bung", "\u00dcbung"}, {"\u00dcbung", "U\u0308bung"}} {
		stored, typed := names[0], names[1]
		w := newWorkspace(t)
		c := w.client(t, "operator")
		path := func(out fields) string {
			t.Helper()
			e, _ := w.store.Lookup(out["id"].(string))
			return e.Path
		}
		data := base64.StdEncoding.EncodeToString([]byte("a;b"))
		folder := "Shared/" + stored
		note := call(t, c, "create_note", changing(0, "note", fields{"path": folder + "/" + stored + ".md", "text": "# Plan\n\nDie " + stored + " am Montag"}), "")
		file := call(t, c, "upload_asset", changing(0, "file", fields{"path": folder + "/" + stored + ".csv", "dataBase64": data}), "")

		// What is there is found.
		ref := "Shared/" + typed + "/" + typed + ".md"
		if e := call(t, c, "lookup", fields{"path": ref}, "")["entry"].(fields); e["id"] != note["id"] {
			t.Error("lookup", e)
		}
		for tool, args := range map[string]fields{"list": {"folder": "Shared/" + typed}, "search": {"folder": "Shared/" + typed, "query": typed + " montag"}} {
			out := call(t, c, tool, args, "")
			found, _ := out["entries"].([]any)
			if hits, ok := out["hits"].([]any); ok {
				found = hits
			}
			if len(found) == 0 || !strings.HasPrefix(found[0].(fields)["path"].(string), folder) {
				t.Error(tool, out)
			}
		}
		read, err := c.ReadResource(t.Context(), &mcp.ReadResourceParams{URI: resourceURI(ref)})
		if err != nil || !strings.HasSuffix(read.Contents[0].Text, "Die "+stored+" am Montag") {
			t.Error("resource", read, err)
		}

		// A comment quotes the note as it is written.
		comment := call(t, c, "create_thread", changing(1, "comment", fields{"id": ref, "quote": "Die " + typed, "text": "Which?"}), "")
		if doc, err := w.store.Read(note["id"].(string)); err != nil || len(doc.Threads) != 1 || doc.Threads[0].Quote != "Die "+stored {
			t.Error(comment, doc.Threads, err)
		}

		// Nothing new may look the same as what is there.
		again := "Shared/" + typed + "/" + typed
		call(t, c, "create_note", changing(0, "twin", fields{"path": again + ".md", "text": ""}), "exists")
		call(t, c, "upload_asset", changing(0, "twin file", fields{"path": again + ".csv", "dataBase64": data}), "exists")
		call(t, c, "move_entry", changing(1, "twin move", fields{"id": "Shared/ref.md", "path": again + ".md"}), "exists")

		// What is new goes into the folder that is there.
		for name, out := range map[string]fields{
			"New.md":   call(t, c, "create_note", changing(0, "new", fields{"path": "Shared/" + typed + "/New.md", "text": ""}), ""),
			"New.csv":  call(t, c, "upload_asset", changing(0, "csv", fields{"path": "Shared/" + typed + "/New.csv", "dataBase64": data}), ""),
			"ref.md":   call(t, c, "move_entry", changing(1, "move", fields{"id": "Shared/ref.md", "path": "Shared/" + typed + "/ref.md"}), ""),
			"Copy.csv": call(t, c, "duplicate_file", changing(0, "copy", fields{"sourceId": "Shared/" + typed + "/" + typed + ".csv", "path": "Shared/" + typed + "/Copy.csv"}), ""),
			// This one replaces what is there.
			stored + ".csv": call(t, c, "upload_asset", changing(file["revision"], "again", fields{"id": file["id"], "path": "Shared/" + typed + "/" + typed + ".csv", "dataBase64": data}), ""),
		} {
			if got := path(out); got != folder+"/"+name {
				t.Errorf("%q is at %q", name, got)
			}
		}
	}
}
