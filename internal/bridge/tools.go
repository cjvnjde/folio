package bridge

import (
	"context"

	"slices"
	"strings"

	"folio/internal/backup"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// permission is what a grant needs for a tool, and whether the tool only looks.
type permission struct {
	scopes   []string // all of them
	readOnly bool
}

var (
	reads    = permission{scopes: []string{scopeRead}, readOnly: true}
	comments = permission{scopes: []string{scopeComment}}
	writes   = permission{scopes: []string{scopeWrite}}
)

// register adds a tool. run gets the access of the caller once it has the
// permission, so a tool never checks scopes itself.
func register[In any, Out answer](server *mcp.Server, store *vault.Store, needs permission, name, description string, run func(access, In) Out) {
	tool := &mcp.Tool{Name: name, Description: description}
	if needs.readOnly {
		tool.Annotations = &mcp.ToolAnnotations{ReadOnlyHint: true}
	}
	mcp.AddTool(server, tool, func(ctx context.Context, req *mcp.CallToolRequest, in In) (*mcp.CallToolResult, any, error) {
		if err := ctx.Err(); err != nil {
			return nil, nil, err
		}
		a, missing, err := newAccess(ctx, store, req.Extra, needs.scopes...)
		if err != nil {
			return nil, nil, err
		}
		if missing != "" {
			return result{"code": "insufficient_scope", "requiredScope": missing}.send()
		}
		return run(a, in).send()
	})
}

func newServer(s *vault.Store, uploadLimit int64, git *backup.Worker) *mcp.Server {
	server := mcp.NewServer(implementation, nil)
	register(server, s, reads, "list", "List visible notes, folders and attachments recursively. Use the returned IDs in other calls.", access.list)
	register(server, s, reads, "search", "Search note text and file or folder paths. Returns scoped excerpts and IDs. Set tag to keep only notes with that tag or one nested in it, also without a query.", access.search)
	register(server, s, reads, "list_tags", "List the tags in use with their number of visible notes. A tag is #name in a note's text or a name in its tags property, as in tags: [trip, family]. Names have letters, digits, emoji, _ and -, and not only digits. #trip/hiking is nested in #trip. Reuse existing tags where they fit.", access.tags)
	register(server, s, reads, "list_templates", "List the templates: ordinary notes in the Templates folder at the root of the vault. To make one, create a note there. {{Where to?}} is a blank for the owner to fill in. {{date}}, {{time}} and {{title}} fill themselves in, with an optional Day.js format as in {{date:D MMMM YYYY}}. The property folder: Trips makes new notes in that folder and its subfolders start from the template; use a list for several folders or / for the whole vault.", access.templates)
	register(server, s, reads, "fill_template", "Get the Markdown for a new note from a template, with the date, time, title and links filled in. Changes nothing: pass the text to create_note. The text is empty when no template applies. Replace a {{blank}} only with what you know and leave the others as they are for the owner.", access.fillTemplate)
	register(server, s, reads, "read", "Read a note's exact Markdown, hash and revision by stable ID.", access.read)
	register(server, s, reads, "backlinks", "Find visible notes that link to this note or attachment.", access.backlinks)
	register(server, s, reads, "list_threads", "Read a note's anchored discussions and document revision.", access.threads)
	register(server, s, comments, "reply", "Reply to an existing discussion at the given document revision.", access.reply)
	register(server, s, comments, "resolve", "Resolve a discussion at the given document revision.", access.resolve)
	register(server, s, writes, "create_note", "Create a new Markdown note in an existing folder. Set expectedRevision to 0. Call fill_template with the path first, in case the owner set a template for the folder.", access.create)
	register(server, s, writes, "patch_note", "Replace a unique exact Markdown substring. Read again on stale_revision.", access.patch)
	register(server, s, writes, "move_note", "Rename or move one note, updating links. Requires unrestricted folder access.", access.move)
	register(server, s, reads, "lookup", "Find a live entry by its exact vault-relative path or a copied Folio link.", access.lookup)
	register(server, s, reads, "list_trash", "List recoverable deleted files and folders.", access.trashList)
	register(server, s, reads, "history", "Read versions newest first including Markdown, merge alternatives and branch parents. Pass nextBefore as before for more.", access.history)
	register(server, s, reads, "outbound_links", "Find visible files linked or embedded in this note.", access.outbound)
	register(server, s, reads, "outline", "List note headings with depth and UTF-16 source offsets.", access.outline)
	register(server, s, reads, "read_asset", "Download attachment bytes as base64 in pages. PNG, JPEG, GIF and WebP images up to 4 MiB are also returned as viewable image content on the first page. Use list or lookup for metadata alone.", access.readAsset)
	register(server, s, comments, "create_thread", "Start a discussion on exact Markdown text, including a table, diagram or image. Use from for repeated quotes.", access.createThread)
	register(server, s, comments, "reanchor_thread", "Reattach an existing discussion to a new quote and reopen it.", access.reanchor)
	register(server, s, comments, "reopen", "Reopen a resolved discussion.", access.reopen)
	register(server, s, comments, "delete_thread", "Delete a discussion and its messages.", access.deleteThread)
	register(server, s, writes, "create_folder", "Create one folder under an existing parent. Set expectedRevision to 0.", access.createFolder)
	register(server, s, writes, "move_entry", "Move or rename a note, attachment or entire folder by stable ID. Specify the full new path. A scoped move must keep all link repairs inside the grant.", access.moveEntry)
	register(server, s, writes, "write_note", "Set the complete Markdown of a note at its exact current revision. Prefer patch_note for localized edits.", access.writeNote)
	register(server, s, writes, "trash", "Move an entry to recoverable trash. For a nonempty folder, explicitly request recursive deletion.", access.trash)
	register(server, s, writes, "restore", "Restore a trashed entry using its trash revision. Folder restores include descendants trashed with it.", access.restore)
	register(server, s, writes, "restore_version", "Apply a saved note or attachment version as a new branch. Use the current expectedRevision.", access.restoreVersion)
	register(server, s, writes, "attach_file", "Insert an existing vault file as a Markdown link without reading its contents. Use upload_asset for new files first. Defaults to appending a paragraph.", access.attach)
	registerUploads(server, s, uploadLimit)
	registerResources(server, s)
	register(server, s, permission{scopes: []string{scopePurge, scopeRead}}, "clear_trash", "Permanently empty all trash after explicit confirmation. Supply the current cursor from an unfiltered list_trash.", access.clearTrash)
	registerGit(server, s, git)
	return server
}

type listArgs struct {
	Folder string `json:"folder,omitempty" jsonschema:"Vault-relative folder, defaults to the entire grant"`
	Offset int    `json:"offset,omitempty" jsonschema:"Start at nextOffset from a previous page"`
}
type searchArgs struct {
	listArgs
	Query string `json:"query,omitempty" jsonschema:"Text to find, required without a tag"`
	Tag   string `json:"tag,omitempty" jsonschema:"Tag without #, such as trip or trip/hiking"`
}
type noteArgs struct {
	ID string `json:"id"`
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

func (a access) read(in noteArgs) result {
	doc, ok := a.note(in.ID)
	if !ok {
		return failure("not_found")
	}
	return result{"entry": doc.Entry, "text": doc.Text}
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

func (a access) threads(in noteArgs) result {
	doc, ok := a.note(in.ID)
	if !ok {
		return failure("not_found")
	}
	return result{"id": doc.ID, "revision": doc.Revision, "threads": doc.Threads}
}
