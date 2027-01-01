package bridge

import (
	"context"
	"slices"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// access is the vault as one request may use it.
type access struct {
	ctx    context.Context
	store  *vault.Store
	info   *auth.TokenInfo
	folder string // the granted folder, or empty for the whole vault
}

// newAccess checks the request's token against the scopes a tool needs. The
// problem names the first that is missing.
func newAccess(ctx context.Context, store *vault.Store, extra *mcp.RequestExtra, needs ...string) (access, *tools.Problem, error) {
	missing := func(scope string) *tools.Problem {
		return &tools.Problem{
			Code: "insufficient_scope", Message: "The owner did not allow this: the grant has no " + scope + " scope.",
			Details: tools.Fields{"requiredScope": scope},
		}
	}
	if extra == nil || extra.TokenInfo == nil {
		return access{}, missing(needs[0]), nil
	}
	info := extra.TokenInfo
	for _, scope := range needs {
		if !slices.Contains(info.Scopes, scope) {
			return access{}, missing(scope), nil
		}
	}
	folder, ok := info.Extra["folder"].(string)
	if !ok {
		// Never take a grant without a folder for one of the whole vault.
		return access{}, nil, auth.ErrInvalidToken
	}
	return access{ctx, store, info, folder}, nil, nil
}

// files are those of the grant.
func (a access) files() tools.Files { return tools.Within(a.store, a.folder) }

// How much an agent gets of a file. A client can show a picture to the model,
// and use the bytes of any other file itself.
const (
	pictureLimit = 4 << 20
	assetPart    = 512 << 10
)

// How long an agent gets the same copy of a web page. Nobody knows when its chat began.
const recently = 15 * time.Minute

// call is what the shared tools get. Whoever makes it adds the Changes.
func (a access) call(cfg Config, web *tools.WebAccess) *tools.Call {
	if !slices.Contains(a.info.Scopes, scopeWeb) {
		web = nil // grep works without it, but not on a page.
	}
	now := time.Now()
	return &tools.Call{
		Context: a.ctx, Files: a.files(), Folder: a.folder, Web: web, PDFs: cfg.Web.PDFs, Sheets: cfg.Sheets,
		Limits: tools.Limits{Picture: pictureLimit, Raw: assetPart, File: cfg.UploadLimit},
		Now:    now, Since: now.Add(-recently), Author: "mcp", Attachments: cfg.Attachments,
	}
}
