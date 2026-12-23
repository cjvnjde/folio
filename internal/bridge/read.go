package bridge

import (
	"net/url"
	"slices"
	"strings"
	"unicode/utf16"

	"folio/internal/vault"
	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
)

type noteArgs struct {
	ID string `json:"id"`
}

type listArgs struct {
	Folder string `json:"folder,omitempty" jsonschema:"Vault-relative folder, defaults to the entire grant"`
	Offset int    `json:"offset,omitempty" jsonschema:"Start at nextOffset from a previous page"`
}

func (a access) list(in listArgs) result {
	folder, ok := a.subfolder(in.Folder)
	if !ok {
		return failure("invalid_folder")
	}
	entries, _ := a.store.Tree()
	entries = slices.DeleteFunc(entries, func(e vault.Entry) bool { return e.Deleted || !inside(folder, e.Path) })
	return page("entries", entries, in.Offset)
}

type searchArgs struct {
	listArgs
	Query string `json:"query,omitempty" jsonschema:"Text to find, required without a tag"`
	Tag   string `json:"tag,omitempty" jsonschema:"Tag without #, such as trip or trip/hiking"`
}

func (a access) search(in searchArgs) result {
	folder, ok := a.subfolder(in.Folder)
	if !ok {
		return failure("invalid_folder")
	}
	if strings.TrimSpace(in.Query) == "" && strings.TrimSpace(in.Tag) == "" || len(in.Query) > 4096 {
		return failure("invalid_query")
	}
	return visibleHits(folder, a.store.Find(a.ctx, in.Query, folder, in.Tag), in.Offset)
}

func visibleHits(folder string, hits []vault.Hit, offset int) result {
	hits = slices.DeleteFunc(hits, func(h vault.Hit) bool { return !inside(folder, h.Path) })
	return page("hits", hits, offset)
}

// Count only what the grant can see, so a tag never hints at other notes.
func (a access) tags(in listArgs) result {
	folder, ok := a.subfolder(in.Folder)
	if !ok {
		return failure("invalid_folder")
	}
	var uses []result
	for _, tag := range a.store.Tags() {
		notes := 0
		for _, id := range tag.Notes {
			if e, ok := a.store.Lookup(id); ok && !e.Deleted && inside(folder, e.Path) {
				notes++
			}
		}
		if notes > 0 {
			uses = append(uses, result{"name": tag.Name, "notes": notes})
		}
	}
	return page("tags", uses, in.Offset)
}

type lookupArgs struct {
	Path string `json:"path" jsonschema:"Exact vault-relative path including the filename for a file, or a copied Folio link containing /n/"`
}

func (a access) lookup(in lookupArgs) result {
	entries, _ := a.store.Tree()
	// No vault path starts with a slash or has a colon.
	if u, err := url.Parse(in.Path); err == nil && strings.HasPrefix(u.Path, "/n/") {
		page := strings.TrimPrefix(u.Path, "/n/")
		entries = slices.DeleteFunc(entries, func(e vault.Entry) bool { return e.Kind == vault.KindFolder || !vault.LinksTo(page, e.ID) })
		// Don't guess when an old short code fits several files.
		if len(entries) == 1 && !entries[0].Deleted && inside(a.folder, entries[0].Path) {
			return result{"entry": entries[0]}
		}
		return failure("not_found")
	}
	if inside(a.folder, in.Path) {
		for _, entry := range entries {
			if !entry.Deleted && entry.Path == in.Path {
				return result{"entry": entry}
			}
		}
	}
	return failure("not_found")
}

func (a access) read(in noteArgs) result {
	doc, ok := a.note(in.ID)
	if !ok {
		return failure("not_found")
	}
	return result{"entry": doc.Entry, "text": doc.Text}
}

func (a access) outline(in backlinksArgs) result {
	doc, ok := a.note(in.ID)
	if !ok {
		return failure("not_found")
	}
	source := []byte(doc.Text)
	root := parser.New().Parse(source)
	var headings []result
	prev, offset := 0, 0
	ast.Walk(root, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if h, ok := n.(*ast.Heading); entering && ok && len(h.Source()) > 0 {
			start := h.Source()[0].Start
			offset += units(doc.Text[prev:start])
			prev = start
			headings = append(headings, result{"level": h.Level, "text": text.NewLines(h.Source()).Str(source), "from": offset})
		}
		return ast.WalkContinue, nil
	})
	out := page("headings", headings, in.Offset)
	out["revision"] = doc.Revision
	return out
}

func units(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

type backlinksArgs struct {
	noteArgs
	Offset int `json:"offset,omitempty"`
}

func (a access) backlinks(in backlinksArgs) result {
	doc, ok := a.entry(in.ID)
	if !ok || doc.Deleted || doc.Kind == vault.KindFolder {
		return failure("not_found")
	}
	links := a.store.Links(in.ID)
	// The target may have moved across a scope boundary while querying links.
	if now, visible := a.entry(in.ID); !visible || now != doc {
		return failure("not_found")
	}
	return visibleHits(a.folder, links.Inbound, in.Offset)
}

func (a access) outbound(in backlinksArgs) result {
	doc, ok := a.note(in.ID)
	if !ok {
		return failure("not_found")
	}
	refs := a.store.Links(in.ID)
	if now, visible := a.entry(in.ID); !visible || now != doc.Entry {
		return failure("not_found")
	}
	return visibleHits(a.folder, refs.Outbound, in.Offset)
}

type historyArgs struct {
	noteArgs
	Before int64 `json:"before,omitempty" jsonschema:"Exclusive upper revision, omitted for newest"`
	Limit  int   `json:"limit,omitempty" jsonschema:"Number of revisions, 1 to 100"`
}

func (a access) history(in historyArgs) result {
	entry, ok := a.entry(in.ID)
	if !ok {
		return failure("not_found")
	}
	if in.Before < 0 || in.Limit < 0 || in.Limit > 100 {
		return failure("invalid_arguments")
	}
	rows, err := a.store.HistoryPage(in.ID, in.Before, in.Limit)
	if now, visible := a.entry(in.ID); err != nil || !visible || now != entry {
		return failure("not_found")
	}
	out := result{"entry": entry}
	if n := len(rows); n > 0 && rows[n-1].Revision > 1 {
		out["nextBefore"] = rows[n-1].Revision
	}
	out["versions"] = slices.DeleteFunc(rows, func(r vault.Revision) bool { return !inside(a.folder, r.Path) })
	return out
}

func (a access) trashList(in listArgs) result {
	folder, ok := a.subfolder(in.Folder)
	if !ok {
		return failure("invalid_folder")
	}
	entries, cursor := a.store.Tree()
	entries = slices.DeleteFunc(entries, func(e vault.Entry) bool { return !e.Deleted || !inside(folder, e.Path) })
	out := page("entries", entries, in.Offset)
	if folder == "" && !out.failed() {
		out["cursor"] = cursor
	}
	return out
}
