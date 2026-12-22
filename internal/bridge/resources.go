package bridge

import (
	"context"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strconv"
	"strings"

	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Resources let a client mention notes and attachments (for example with @ in
// Claude Code). URIs carry the vault path so mentions stay readable; use the
// tools for stable IDs, revisions and edits.
const (
	resourcePrefix   = "folio://vault/"
	resourcePage     = 500
	resourceMaxBytes = 4 << 20
)

func resourceURI(p string) string {
	parts := strings.Split(p, "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return resourcePrefix + strings.Join(parts, "/")
}

func resourcePath(uri string) (string, bool) {
	rest, ok := strings.CutPrefix(uri, resourcePrefix)
	if !ok {
		return "", false
	}
	p, err := url.PathUnescape(rest)
	return p, err == nil && vault.ValidPath(p)
}

func mimeOf(e vault.Entry) string {
	if e.Kind == vault.KindNote {
		return "text/markdown"
	}
	if t := mime.TypeByExtension(path.Ext(e.Path)); t != "" {
		return t
	}
	return "application/octet-stream"
}

// readAccess builds the caller's access from its token, requiring read scope.
func readAccess(ctx context.Context, s *vault.Store, req mcp.Request) (access, bool) {
	extra := req.GetExtra()
	if extra == nil || extra.TokenInfo == nil || !slices.Contains(extra.TokenInfo.Scopes, "read") {
		return access{}, false
	}
	folder, ok := extra.TokenInfo.Extra["folder"].(string)
	return access{ctx, s, extra.TokenInfo, folder}, ok
}

func (a access) resources(cursor string) (*mcp.ListResourcesResult, error) {
	offset := 0
	if cursor != "" {
		n, err := strconv.Atoi(cursor)
		if err != nil || n < 0 {
			return nil, invalidParams("invalid cursor")
		}
		offset = n
	}
	entries, _ := a.store.Tree()
	entries = slices.DeleteFunc(entries, func(e vault.Entry) bool {
		return e.Deleted || e.Kind == vault.KindFolder || !inside(a.folder, e.Path)
	})
	out := &mcp.ListResourcesResult{Resources: []*mcp.Resource{}, Cacheable: private}
	entries = entries[min(offset, len(entries)):]
	if len(entries) > resourcePage {
		entries = entries[:resourcePage]
		out.NextCursor = strconv.Itoa(offset + resourcePage)
	}
	for _, e := range entries {
		out.Resources = append(out.Resources, &mcp.Resource{
			URI: resourceURI(e.Path), Name: e.Path, Title: path.Base(e.Path),
			MIMEType: mimeOf(e), Size: e.Size,
		})
	}
	return out, nil
}

func (a access) readResource(uri string) (*mcp.ReadResourceResult, error) {
	p, ok := resourcePath(uri)
	if !ok || !inside(a.folder, p) {
		return nil, mcp.ResourceNotFoundError(uri)
	}
	var entry vault.Entry
	entries, _ := a.store.Tree()
	for _, e := range entries {
		if !e.Deleted && e.Path == p {
			entry = e
		}
	}
	if entry.ID == "" {
		return nil, mcp.ResourceNotFoundError(uri)
	}
	contents := &mcp.ResourceContents{URI: uri, MIMEType: mimeOf(entry)}
	switch entry.Kind {
	case vault.KindNote:
		doc, ok := a.note(entry.ID)
		if !ok {
			return nil, mcp.ResourceNotFoundError(uri)
		}
		contents.Text = doc.Text
	case vault.KindAsset:
		if entry.Size > resourceMaxBytes {
			return nil, invalidParams("file is larger than 4 MiB; use the read_asset tool")
		}
		f, current, err := a.store.Asset(entry.ID)
		if err != nil {
			return nil, mcp.ResourceNotFoundError(uri)
		}
		defer f.Close()
		data := make([]byte, current.Size)
		if _, err := io.ReadFull(io.NewSectionReader(f, 0, current.Size), data); err != nil {
			return nil, err
		}
		if contents.MIMEType == "application/octet-stream" {
			contents.MIMEType = http.DetectContentType(data)
		}
		contents.Blob = data
	default:
		return nil, mcp.ResourceNotFoundError(uri)
	}
	return &mcp.ReadResourceResult{Contents: []*mcp.ResourceContents{contents}, Cacheable: private}, nil
}

// The middleware bypasses the SDK step that fills these required fields.
// Results depend on the caller's grant and change with the vault, so they are
// private and immediately stale.
var private = mcp.Cacheable{CacheScope: "private"}

func invalidParams(msg string) error {
	return &jsonrpc.Error{Code: jsonrpc.CodeInvalidParams, Message: msg}
}

// registerResources answers resources/list and resources/read from the live
// vault, scoped to the caller's grant. The template only advertises the
// capability and URI shape; the middleware serves both methods.
func registerResources(server *mcp.Server, s *vault.Store) {
	server.AddResourceTemplate(&mcp.ResourceTemplate{
		URITemplate: resourcePrefix + "{+path}", Name: "file",
		Description: "A note (Markdown) or attachment by vault-relative path",
	}, func(ctx context.Context, req *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
		return nil, mcp.ResourceNotFoundError(req.Params.URI)
	})
	server.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			switch method {
			case "resources/list":
				a, ok := readAccess(ctx, s, req)
				if !ok {
					return &mcp.ListResourcesResult{Resources: []*mcp.Resource{}, Cacheable: private}, nil
				}
				params, _ := req.GetParams().(*mcp.ListResourcesParams)
				cursor := ""
				if params != nil {
					cursor = params.Cursor
				}
				return a.resources(cursor)
			case "resources/read":
				params, _ := req.GetParams().(*mcp.ReadResourceParams)
				if params == nil {
					return nil, invalidParams("missing uri")
				}
				a, ok := readAccess(ctx, s, req)
				if !ok {
					return nil, mcp.ResourceNotFoundError(params.URI)
				}
				return a.readResource(params.URI)
			}
			return next(ctx, method, req)
		}
	})
}

// forwardResources relays resource listing and reads from the workspace, which
// applies the grant, to a stdio client.
func forwardResources(ctx context.Context, proxy *mcp.Server, upstream *mcp.ClientSession) {
	for t, err := range upstream.ResourceTemplates(ctx, nil) {
		if err != nil {
			break
		}
		proxy.AddResourceTemplate(t, func(ctx context.Context, req *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
			return upstream.ReadResource(ctx, req.Params)
		})
	}
	proxy.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			switch method {
			case "resources/list":
				params, _ := req.GetParams().(*mcp.ListResourcesParams)
				return upstream.ListResources(ctx, params)
			case "resources/read":
				params, _ := req.GetParams().(*mcp.ReadResourceParams)
				if params == nil {
					return nil, invalidParams("missing uri")
				}
				return upstream.ReadResource(ctx, params)
			}
			return next(ctx, method, req)
		}
	})
}
