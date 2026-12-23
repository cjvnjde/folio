package bridge

import (
	"errors"
	"strings"

	"folio/internal/links"
	"folio/internal/vault"
)

type pathArgs struct {
	Path string `json:"path" jsonschema:"Exact vault-relative path including the filename for a file"`
}

type entryChange struct {
	change
	noteArgs
}

type createArgs struct {
	change
	Path string `json:"path" jsonschema:"Vault-relative destination ending in .md"`
	Text string `json:"text"`
}

func (a access) create(in createArgs) result {
	if !a.destination(in.Path) {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "create_note", newEntry, in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind = vault.OpKindCreate
		op.FileKind = vault.KindNote
		op.EntityID = digest("note:" + op.OpID)[:32]
		op.Path = in.Path
		op.Text = in.Text
		return ""
	})
}

type folderArgs struct {
	change
	pathArgs
}

func (a access) createFolder(in folderArgs) result {
	if !a.destination(in.Path) {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "create_folder", newEntry, in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind, op.FileKind, op.Path = vault.OpKindCreate, vault.KindFolder, in.Path
		op.EntityID = digest("folder:" + op.OpID)[:32]
		return ""
	})
}

type patchArgs struct {
	change
	noteArgs
	ExpectedText string `json:"expectedText" jsonschema:"Unique exact old text; empty only for an empty note"`
	Replacement  string `json:"replacement"`
}

func (a access) patch(in patchArgs) result {
	return a.apply(in.change, "patch_note", liveNote(in.ID), in, func(op *vault.Operation, doc vault.Document) string {
		at := strings.Index(doc.Text, in.ExpectedText)
		if at < 0 || at != strings.LastIndex(doc.Text, in.ExpectedText) {
			return "text_mismatch"
		}
		op.Kind = vault.OpKindEdit
		op.Text = doc.Text[:at] + in.Replacement + doc.Text[at+len(in.ExpectedText):]
		return ""
	})
}

type writeArgs struct {
	entryChange
	Text string `json:"text"`
}

func (a access) writeNote(in writeArgs) result {
	return a.apply(in.change, "write_note", liveNote(in.ID), in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind, op.Text = vault.OpKindEdit, in.Text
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
	return a.apply(in.change, "attach_file", liveNote(in.ID), in, func(op *vault.Operation, doc vault.Document) string {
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

type moveArgs struct {
	change
	noteArgs
	Path string `json:"path" jsonschema:"New vault-relative path ending in .md"`
}

func (a access) move(in moveArgs) result {
	// Link repair can change other notes outside a folder grant.
	if a.folder != "" {
		return failure("unrestricted_folder_required")
	}
	if !vault.ValidPath(in.Path) {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "move_note", liveNote(in.ID), in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind = vault.OpKindMove
		op.Path = in.Path
		return ""
	})
}

type moveEntryArgs struct {
	entryChange
	pathArgs
}

func (a access) moveEntry(in moveEntryArgs) result {
	if !a.destination(in.Path) {
		return failure("invalid_destination")
	}
	return a.apply(in.change, "move_entry", liveEntry(in.ID), in, func(op *vault.Operation, doc vault.Document) string {
		if doc.Path == a.folder {
			return "invalid_destination"
		}
		op.Kind, op.Path = vault.OpKindMove, in.Path
		return ""
	})
}

type trashArgs struct {
	entryChange
	Recursive bool `json:"recursive,omitempty"`
}

func (a access) trash(in trashArgs) result {
	return a.apply(in.change, "trash", liveEntry(in.ID), in, func(op *vault.Operation, doc vault.Document) string {
		if doc.Path == a.folder {
			return "invalid_destination"
		}
		op.Kind, op.Recursive = vault.OpKindTrash, in.Recursive
		return ""
	})
}

func (a access) restore(in entryChange) result {
	return a.apply(in.change, "restore", trashedEntry(in.ID), in, func(op *vault.Operation, _ vault.Document) string {
		op.Kind = vault.OpKindRestore
		return ""
	})
}

type versionArgs struct {
	entryChange
	Revision int64 `json:"revision" jsonschema:"Older version to apply"`
}

func (a access) restoreVersion(in versionArgs) result {
	return a.apply(in.change, "restore_version", liveEntry(in.ID), in, func(op *vault.Operation, doc vault.Document) string {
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

type purgeArgs struct {
	Confirm bool  `json:"confirm"`
	Cursor  int64 `json:"expectedCursor"`
}

func (a access) clearTrash(in purgeArgs) result {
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
