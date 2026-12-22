package bridge

import (
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"unicode/utf16"

	"folio/internal/links"
	"folio/internal/vault"
	"github.com/yuin/goldmark/v2/ast"
	"github.com/yuin/goldmark/v2/parser"
	"github.com/yuin/goldmark/v2/text"
)

type pathArgs struct {
	Path string `json:"path" jsonschema:"Exact vault-relative path including the filename for a file"`
}

type entryChange struct {
	change
	noteArgs
}

func (a access) entry(id string) (vault.Entry, bool) {
	e, ok := a.store.Lookup(id)
	return e, ok && inside(a.folder, e.Path)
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

func (a access) trashList(in listArgs) result {
	folder, ok := a.subfolder(in.Folder)
	if !ok {
		return failure("invalid_folder")
	}
	entries, cursor := a.store.Tree()
	entries = slices.DeleteFunc(entries, func(e vault.Entry) bool { return !e.Deleted || !inside(folder, e.Path) })
	out := page("entries", entries, in.Offset)
	if folder == "" && out["code"] == nil {
		out["cursor"] = cursor
	}
	return out
}

type purgeArgs struct {
	Confirm bool  `json:"confirm"`
	Cursor  int64 `json:"expectedCursor"`
}

func (a access) clearTrash(in purgeArgs) result {
	if !slices.Contains(a.info.Scopes, "read") {
		return result{"code": "insufficient_scope", "requiredScope": "read"}
	}
	if !in.Confirm || in.Cursor <= 0 {
		return failure("confirmation_required")
	}
	if err := a.store.ClearTrashAt(in.Cursor); err != nil {
		if errors.Is(err, vault.ErrStale) {
			return failure("stale_cursor")
		}
		return failure("purge_failed")
	}
	return result{"ok": true}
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

func units(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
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

type assetArgs struct {
	noteArgs
	Offset   int64 `json:"offset,omitempty" jsonschema:"Byte offset from nextOffset"`
	Expected int64 `json:"expectedRevision,omitempty" jsonschema:"Pass on subsequent pages to prevent mixing versions"`
}

func (a access) readAsset(in assetArgs) result {
	entry, ok := a.entry(in.ID)
	if !ok || entry.Deleted || entry.Kind != vault.KindAsset {
		return failure("not_found")
	}
	if in.Expected != 0 && in.Expected != entry.Revision {
		return failure("stale_revision")
	}
	if in.Offset < 0 || in.Offset > entry.Size {
		return failure("invalid_offset")
	}
	f, current, err := a.store.Asset(in.ID)
	if err != nil {
		return failure("not_found")
	}
	defer f.Close()
	if current != entry {
		return failure("stale_revision")
	}
	data := make([]byte, min(512<<10, entry.Size-in.Offset))
	if _, err = io.ReadFull(io.NewSectionReader(f, in.Offset, int64(len(data))), data); err != nil {
		return failure("read_failed")
	}
	out := result{"entry": entry, "dataBase64": base64.StdEncoding.EncodeToString(data)}
	if next := in.Offset + int64(len(data)); next < entry.Size {
		out["nextOffset"] = next
	}
	if in.Offset == 0 {
		if img, ok := viewable(f, entry.Size, data); ok {
			out[imageKey] = img
		}
	}
	return out
}

// Images a model client can display. SVG is text and stays in dataBase64.
var imageTypes = []string{"image/png", "image/jpeg", "image/gif", "image/webp"}

const imageLimit = 4 << 20

type image struct {
	data []byte
	mime string
}

// viewable returns the whole file as image content on the first page, so a
// client can show it even when dataBase64 is paged.
func viewable(f io.ReaderAt, size int64, first []byte) (image, bool) {
	mime := http.DetectContentType(first)
	if size > imageLimit || !slices.Contains(imageTypes, mime) {
		return image{}, false
	}
	data := first
	if int64(len(data)) < size {
		data = make([]byte, size)
		if _, err := io.ReadFull(io.NewSectionReader(f, 0, size), data); err != nil {
			return image{}, false
		}
	}
	return image{data, mime}, true
}

type folderArgs struct {
	change
	pathArgs
}

func (a access) createFolder(in folderArgs) result {
	if !inside(a.folder, in.Path) || in.Path == a.folder {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "create_folder", "", in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind, op.FileKind, op.Path = vault.OpKindCreate, vault.KindFolder, in.Path
		op.EntityID = digest("folder:" + op.OpID)[:32]
		return ""
	})
}

type moveEntryArgs struct {
	entryChange
	pathArgs
}

func (a access) moveEntry(in moveEntryArgs) result {
	if !inside(a.folder, in.Path) || in.Path == a.folder {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "move_entry", in.ID, in, func(op *vault.Operation, doc vault.Document) string {
		if doc.Path == a.folder {
			return "invalid_destination"
		}
		op.Kind, op.Path = vault.OpKindMove, in.Path
		return ""
	})
}

type writeArgs struct {
	entryChange
	Text string `json:"text"`
}

func (a access) writeNote(in writeArgs) result {
	return a.apply(in.change, "write_note", in.ID, in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind, op.Text = vault.OpKindEdit, in.Text
		return ""
	})
}

type trashArgs struct {
	entryChange
	Recursive bool `json:"recursive,omitempty"`
}

func (a access) trash(in trashArgs) result {
	return a.apply(in.change, "trash", in.ID, in, func(op *vault.Operation, doc vault.Document) string {
		if doc.Path == a.folder {
			return "invalid_destination"
		}
		op.Kind, op.Recursive = vault.OpKindTrash, in.Recursive
		return ""
	})
}

func (a access) restore(in entryChange) result {
	return a.apply(in.change, "restore", in.ID, in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind = vault.OpKindRestore
		return ""
	})
}

type versionArgs struct {
	entryChange
	Revision int64 `json:"revision" jsonschema:"Older version to apply"`
}

func (a access) restoreVersion(in versionArgs) result {
	return a.apply(in.change, "restore_version", in.ID, in, func(op *vault.Operation, doc vault.Document) string {
		if in.Revision <= 0 || in.Revision >= doc.Revision || doc.Kind == vault.KindFolder {
			return "invalid_revision"
		}
		rows, err := a.store.HistoryPage(in.ID, in.Revision+1, 1)
		if err != nil || len(rows) == 0 || rows[0].Revision != in.Revision || !inside(a.folder, rows[0].Path) {
			return "not_found"
		}
		op.Kind, op.RestoreRevision = vault.OpKindRestore, in.Revision
		return ""
	})
}

type attachArgs struct {
	entryChange
	FileID string `json:"fileId" jsonschema:"ID of a live vault attachment or another note"`
	Embed  bool   `json:"embed,omitempty" jsonschema:"Use a preview embed instead of a normal download or note link"`
	After  string `json:"after,omitempty" jsonschema:"Insert after this unique exact Markdown passage, otherwise append"`
}

func (a access) attach(in attachArgs) result {
	return a.apply(in.change, "attach_file", in.ID, in, func(op *vault.Operation, doc vault.Document) string {
		file, ok := a.entry(in.FileID)
		if !ok || file.Deleted || file.Kind == vault.KindFolder || file.ID == doc.ID {
			return "not_found"
		}
		at := len(doc.Text)
		if in.After != "" {
			start := strings.Index(doc.Text, in.After)
			if start < 0 || start != strings.LastIndex(doc.Text, in.After) {
				return "text_mismatch"
			}
			at = start + len(in.After)
		}
		link := links.Markdown(doc.Path, file.Path)
		if in.Embed {
			link = "!" + link
		}
		eol := "\n"
		if strings.Contains(doc.Text, "\r\n") {
			eol = "\r\n"
		}
		before, after := doc.Text[:at], doc.Text[at:]
		paragraph := func(text string, has func(string, string) bool) string {
			if text == "" || has(text, eol+eol) {
				return ""
			}
			if has(text, eol) {
				return eol
			}
			return eol + eol
		}
		op.Kind, op.RequiredEntry = vault.OpKindEdit, &file
		op.Text = before + paragraph(before, strings.HasSuffix) + link + paragraph(after, strings.HasPrefix) + after
		if after == "" && strings.HasSuffix(before, eol) {
			op.Text += eol
		}
		return ""
	})
}
