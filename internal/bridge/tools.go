package bridge

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type result map[string]any

func failure(code string) result { return result{"code": code} }

type access struct {
	store  *vault.Store
	info   *auth.TokenInfo
	folder string
}

func register[In any](server *mcp.Server, store *vault.Store, scope, name, description string, run func(access, In) result) {
	mcp.AddTool(server, &mcp.Tool{Name: name, Description: description}, func(ctx context.Context, req *mcp.CallToolRequest, in In) (*mcp.CallToolResult, any, error) {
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
			out = run(access{store, info, folder}, in)
		}
		if out["code"] != nil {
			// The SDK only packs the typed output on success.
			text, err := json.Marshal(out)
			return &mcp.CallToolResult{
				IsError: true, StructuredContent: out,
				Content: []mcp.Content{&mcp.TextContent{Text: string(text)}},
			}, nil, err
		}
		return nil, out, nil
	})
}

func newServer(s *vault.Store) *mcp.Server {
	server := mcp.NewServer(implementation, nil)
	register(server, s, "read", "list", "List visible notes, folders and attachments recursively. Use the returned IDs in other calls.", access.list)
	register(server, s, "read", "search", "Search visible note text. Returns scoped excerpts.", access.search)
	register(server, s, "read", "read", "Read a note's exact Markdown, hash and revision by stable ID.", access.read)
	register(server, s, "read", "backlinks", "Find visible notes that link to this note.", access.backlinks)
	register(server, s, "read", "list_threads", "Read a note's anchored discussions and document revision.", access.threads)
	register(server, s, "comment", "reply", "Reply to an existing discussion at the given document revision.", access.reply)
	register(server, s, "comment", "resolve", "Resolve a discussion at the given document revision.", access.resolve)
	register(server, s, "write", "create_note", "Create a new Markdown note in an existing folder. Set expectedRevision to 0.", access.create)
	register(server, s, "write", "patch_note", "Replace a unique exact Markdown substring. Read again on stale_revision.", access.patch)
	register(server, s, "write", "move_note", "Rename or move one note, updating links. Requires unrestricted folder access.", access.move)
	return server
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
	doc, ok := a.note(in.ID)
	if !ok {
		return failure("not_found")
	}
	links := a.store.Links(in.ID)
	// The target may have moved across a scope boundary while querying links.
	if now, visible := a.note(in.ID); !visible || now.Revision != doc.Revision {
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
