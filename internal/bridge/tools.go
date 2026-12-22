package bridge

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strings"

	"folio/internal/backup"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type result map[string]any

// imageKey carries an image out of a tool result; it is never serialized.
const imageKey = "\x00image"

func failure(code string) result { return result{"code": code} }

type access struct {
	ctx    context.Context
	store  *vault.Store
	info   *auth.TokenInfo
	folder string
}

func register[In any](server *mcp.Server, store *vault.Store, scope, name, description string, run func(access, In) result) {
	tool := &mcp.Tool{Name: name, Description: description}
	if scope == "read" || name == "git_status" {
		tool.Annotations = &mcp.ToolAnnotations{ReadOnlyHint: true}
	}
	mcp.AddTool(server, tool, func(ctx context.Context, req *mcp.CallToolRequest, in In) (*mcp.CallToolResult, any, error) {
		if err := ctx.Err(); err != nil {
			return nil, nil, err
		}
		var out result
		if req.Extra == nil || req.Extra.TokenInfo == nil || !slices.Contains(req.Extra.TokenInfo.Scopes, scope) {
			out = result{"code": "insufficient_scope", "requiredScope": scope}
		} else {
			info := req.Extra.TokenInfo
			folder, ok := info.Extra["folder"].(string)
			if !ok {
				return nil, nil, auth.ErrInvalidToken
			}
			out = run(access{ctx, store, info, folder}, in)
		}
		if out["code"] != nil {
			// The SDK only packs the typed output on success.
			text, err := json.Marshal(out)
			return &mcp.CallToolResult{
				IsError: true, StructuredContent: out,
				Content: []mcp.Content{&mcp.TextContent{Text: string(text)}},
			}, nil, err
		}
		if img, ok := out[imageKey].(image); ok {
			// Show the picture to the model; structured output keeps the bytes for
			// programs, so the text block omits them instead of sending them twice.
			delete(out, imageKey)
			summary := maps.Clone(out)
			delete(summary, "dataBase64")
			text, err := json.Marshal(summary)
			return &mcp.CallToolResult{Content: []mcp.Content{
				&mcp.TextContent{Text: string(text)},
				&mcp.ImageContent{Data: img.data, MIMEType: img.mime},
			}}, out, err
		}
		return nil, out, nil
	})
}

func newServer(s *vault.Store, uploadLimit int64, git *backup.Worker) *mcp.Server {
	server := mcp.NewServer(implementation, nil)
	register(server, s, "read", "list", "List visible notes, folders and attachments recursively. Use the returned IDs in other calls.", access.list)
	register(server, s, "read", "search", "Search note text and file or folder paths. Returns scoped excerpts and IDs.", access.search)
	register(server, s, "read", "read", "Read a note's exact Markdown, hash and revision by stable ID.", access.read)
	register(server, s, "read", "backlinks", "Find visible notes that link to this note or attachment.", access.backlinks)
	register(server, s, "read", "list_threads", "Read a note's anchored discussions and document revision.", access.threads)
	register(server, s, "comment", "reply", "Reply to an existing discussion at the given document revision.", access.reply)
	register(server, s, "comment", "resolve", "Resolve a discussion at the given document revision.", access.resolve)
	register(server, s, "write", "create_note", "Create a new Markdown note in an existing folder. Set expectedRevision to 0.", access.create)
	register(server, s, "write", "patch_note", "Replace a unique exact Markdown substring. Read again on stale_revision.", access.patch)
	register(server, s, "write", "move_note", "Rename or move one note, updating links. Requires unrestricted folder access.", access.move)
	register(server, s, "read", "lookup", "Find a live entry by its exact vault-relative path or a copied Folio link.", access.lookup)
	register(server, s, "read", "list_trash", "List recoverable deleted files and folders.", access.trashList)
	register(server, s, "read", "history", "Read versions newest first including Markdown, merge alternatives and branch parents. Pass nextBefore as before for more.", access.history)
	register(server, s, "read", "outbound_links", "Find visible files linked or embedded in this note.", access.outbound)
	register(server, s, "read", "outline", "List note headings with depth and UTF-16 source offsets.", access.outline)
	register(server, s, "read", "read_asset", "Download attachment bytes as base64 in pages. PNG, JPEG, GIF and WebP images up to 4 MiB are also returned as viewable image content on the first page. Use list or lookup for metadata alone.", access.readAsset)
	register(server, s, "comment", "create_thread", "Start a discussion on exact Markdown text, including a table, diagram or image. Use from for repeated quotes.", access.createThread)
	register(server, s, "comment", "reanchor_thread", "Reattach an existing discussion to a new quote and reopen it.", access.reanchor)
	register(server, s, "comment", "reopen", "Reopen a resolved discussion.", access.reopen)
	register(server, s, "comment", "delete_thread", "Delete a discussion and its messages.", access.deleteThread)
	register(server, s, "write", "create_folder", "Create one folder under an existing parent. Set expectedRevision to 0.", access.createFolder)
	register(server, s, "write", "move_entry", "Move or rename a note, attachment or entire folder by stable ID. Specify the full new path. A scoped move must keep all link repairs inside the grant.", access.moveEntry)
	register(server, s, "write", "write_note", "Set the complete Markdown of a note at its exact current revision. Prefer patch_note for localized edits.", access.writeNote)
	register(server, s, "write", "trash", "Move an entry to recoverable trash. For a nonempty folder, explicitly request recursive deletion.", access.trash)
	register(server, s, "write", "restore", "Restore a trashed entry using its trash revision. Folder restores include descendants trashed with it.", access.restore)
	register(server, s, "write", "restore_version", "Apply a saved note or attachment version as a new branch. Use the current expectedRevision.", access.restoreVersion)
	register(server, s, "write", "attach_file", "Insert an existing vault file as a Markdown link without reading its contents. Use upload_asset for new files first. Defaults to appending a paragraph.", access.attach)
	registerUploads(server, s, uploadLimit)
	registerResources(server, s)
	register(server, s, "purge", "clear_trash", "Permanently empty all trash after explicit confirmation. Supply the current cursor from an unfiltered list_trash.", access.clearTrash)
	register(server, s, "git", "git_status", "Get the vault checkpoint and remote sync status.", func(a access, _ struct{}) result {
		if git == nil {
			return failure("git_unavailable")
		}
		return result{"status": git.Status()}
	})
	register(server, s, "git", "git_sync", "Run a checkpoint and sync the configured Git remote. Only confirm after the owner approves pending changes in git_status.", func(a access, in syncArgs) result {
		if git == nil {
			return failure("git_unavailable")
		}
		if err := git.Sync(a.ctx, in.Confirm); err != nil {
			return result{"code": "git_sync_failed", "status": git.Status()}
		}
		return result{"status": git.Status()}
	})
	return server
}

type syncArgs struct {
	Confirm bool `json:"confirm,omitempty"`
}

type listArgs struct {
	Folder string `json:"folder,omitempty" jsonschema:"Vault-relative folder, defaults to the entire grant"`
	Offset int    `json:"offset,omitempty" jsonschema:"Start at nextOffset from a previous page"`
}
type searchArgs struct {
	listArgs
	Query string `json:"query"`
}
type noteArgs struct {
	ID string `json:"id"`
}

func (a access) subfolder(folder string) (string, bool) {
	if folder == "" {
		return a.folder, true
	}
	return folder, inside(a.folder, folder)
}

const pageSize = 100

func page[T any](key string, items []T, offset int) result {
	if offset < 0 {
		return failure("invalid_offset")
	}
	items = items[min(offset, len(items)):]
	out := result{}
	if len(items) > pageSize {
		items = items[:pageSize]
		out["nextOffset"] = offset + pageSize
	}
	if items == nil {
		items = []T{}
	}
	out[key] = items
	return out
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
	if strings.TrimSpace(in.Query) == "" || len(in.Query) > 4096 {
		return failure("invalid_query")
	}
	hits := a.store.Search(in.Query, folder)
	seen := make(map[string]bool, len(hits))
	for _, hit := range hits {
		seen[hit.ID] = true
	}
	entries, _ := a.store.Tree()
	query := strings.ToLower(strings.TrimSpace(in.Query))
	for _, e := range entries {
		if !e.Deleted && !seen[e.ID] && inside(folder, e.Path) && strings.Contains(strings.ToLower(e.Path), query) {
			hits = append(hits, vault.Hit{ID: e.ID, Path: e.Path, Excerpt: e.Path})
		}
	}
	return visibleHits(folder, hits, in.Offset)
}

func visibleHits(folder string, hits []vault.Hit, offset int) result {
	hits = slices.DeleteFunc(hits, func(h vault.Hit) bool { return !inside(folder, h.Path) })
	return page("hits", hits, offset)
}

func (a access) note(id string) (vault.Document, bool) {
	doc, err := a.store.Read(id)
	return doc, err == nil && doc.Kind == "note" && inside(a.folder, doc.Path)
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
	if !ok || doc.Deleted || doc.Kind == "folder" {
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
