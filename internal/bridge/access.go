package bridge

import (
	"context"
	"slices"

	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// access is the vault as one request may use it. Its methods are the tools.
type access struct {
	ctx    context.Context
	store  *vault.Store
	info   *auth.TokenInfo
	folder string // the granted folder, or empty for the whole vault
}

// newAccess checks the request's token against the scopes a tool needs. If one
// is missing, it names the first.
func newAccess(ctx context.Context, store *vault.Store, extra *mcp.RequestExtra, needs ...string) (a access, missing string, err error) {
	if extra == nil || extra.TokenInfo == nil {
		return access{}, needs[0], nil
	}
	info := extra.TokenInfo
	for _, scope := range needs {
		if !slices.Contains(info.Scopes, scope) {
			return access{}, scope, nil
		}
	}
	folder, ok := info.Extra["folder"].(string)
	if !ok {
		// Never take a grant without a folder for one of the whole vault.
		return access{}, "", auth.ErrInvalidToken
	}
	return access{ctx, store, info, folder}, "", nil
}

// entry finds a file or folder in the grant, also in the trash.
func (a access) entry(id string) (vault.Entry, bool) {
	e, ok := a.store.Lookup(id)
	return e, ok && inside(a.folder, e.Path)
}

// note reads a live note in the grant.
func (a access) note(id string) (vault.Document, bool) {
	doc, err := a.store.Read(id)
	return doc, err == nil && doc.Kind == vault.KindNote && inside(a.folder, doc.Path)
}

// subfolder is the folder a call wants to look in, by default all of the grant.
func (a access) subfolder(folder string) (string, bool) {
	if folder == "" {
		return a.folder, true
	}
	return folder, inside(a.folder, folder)
}

// destination reports whether a file may be put at a path. The granted folder
// itself belongs to the owner.
func (a access) destination(path string) bool {
	return inside(a.folder, path) && path != a.folder
}
