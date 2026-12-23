package ai

import (
	"context"
	"encoding/json/jsontext"
	"fmt"

	"folio/internal/textpos"
	"folio/internal/vault"
)

var searchVault = tool{
	toolSpec: toolSpec{
		Name:        "search_vault",
		Description: "List vault paths or find matching paths and note text. Omit query to browse. Optional folder is a vault-relative path. Optional tag keeps only notes with that tag or one nested in it. Pass next for another page.",
		Parameters: jsontext.Value(`{
  "type":"object","additionalProperties":false,
  "properties":{
    "query":{"type":"string","description":"At most 4096 UTF-8 bytes."},
    "folder":{"type":"string"},
    "tag":{"type":"string"},
    "offset":{"type":"integer","minimum":0}
  }
}`),
	},
	activity: "Searching notes…",
	lookup:   (*work).searchVault,
}

var readNote = tool{
	toolSpec: toolSpec{
		Name:        "read_note",
		Description: "Read a different live Markdown note by exact vault path. Pass next to continue.",
		Parameters: jsontext.Value(`{
  "type":"object","required":["path"],"additionalProperties":false,
  "properties":{
    "path":{"type":"string"},
    "byteOffset":{"type":"integer","minimum":0}
  }
}`),
	},
	activity: "Reading a note…",
	lookup:   (*work).readNote,
}

func (w *work) searchVault(ctx context.Context, args string) (any, error) {
	var q struct {
		Query  string `json:"query,omitempty"`
		Folder string `json:"folder,omitempty"`
		Tag    string `json:"tag,omitempty"`
		Offset int    `json:"offset,omitzero"`
	}
	if err := arguments(args, &q); err != nil {
		return nil, err
	}
	if q.Offset < 0 || len(q.Query) > 4096 {
		return nil, mistake("Use a query of up to 4096 UTF-8 bytes, and pass next unchanged.")
	}
	hits := w.docs.Find(ctx, q.Query, q.Folder, q.Tag)
	hits = hits[min(q.Offset, len(hits)):]
	result := map[string]any{}
	if len(hits) > 20 {
		hits = hits[:20]
		q.Offset += len(hits)
		result["next"] = q
	}
	matches := []map[string]string{}
	for _, hit := range hits {
		e, ok := w.docs.Lookup(hit.ID)
		if !ok || e.Deleted {
			continue
		}
		item := map[string]string{"kind": string(e.Kind), "path": e.Path}
		// A match in the path alone has nothing to quote.
		if hit.Excerpt != hit.Path {
			item["excerpt"] = hit.Excerpt
		}
		matches = append(matches, item)
	}
	result["matches"] = matches
	return result, nil
}

type noteRegion struct {
	entry  vault.Entry
	region *region
}

func (w *work) readNote(_ context.Context, args string) (any, error) {
	var q struct {
		Path   string `json:"path"`
		Offset int    `json:"byteOffset"`
	}
	if err := arguments(args, &q); err != nil {
		return nil, err
	}
	tree, _ := w.docs.Tree()
	for _, e := range tree {
		if e.Path != q.Path || e.Deleted || e.Kind != vault.KindNote {
			continue
		}
		if e.ID == w.DocumentID {
			return nil, mistake("Use the current page snapshot and its editable regions.")
		}
		doc, err := w.docs.Read(e.ID)
		if err != nil || doc.Entry != e {
			return nil, errSnapshot
		}
		if !boundary(doc.Text, q.Offset) || q.Offset > 0 && q.Offset == len(doc.Text) {
			return nil, mistake("byteOffset is outside this note or inside a character. Pass next unchanged.")
		}
		r := &region{ID: fmt.Sprintf("note-%d", len(w.foreign)+1), Text: left(doc.Text[q.Offset:], 8192), from: textpos.Units(doc.Text[:q.Offset])}
		w.foreign[r.ID] = noteRegion{e, r}
		result := map[string]any{"path": q.Path, "regionId": r.ID, "text": r.Text}
		if q.Offset += len(r.Text); q.Offset < len(doc.Text) {
			result["next"] = q
		}
		return result, nil
	}
	return nil, mistake("Note not found. Check the exact path with search_vault.")
}
