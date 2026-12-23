package bridge

import (
	"errors"

	"folio/internal/backup"
	"folio/internal/tools"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type purgeArgs struct {
	Confirm bool  `json:"confirm" jsonschema:"True once the owner agreed"`
	Cursor  int64 `json:"expectedCursor" jsonschema:"cursor of the list_trash that the owner saw"`
}

type syncArgs struct {
	Confirm bool `json:"confirm,omitempty" jsonschema:"True once the owner agreed to the pending changes in git_status"`
}

// registerWhole adds what concerns the whole vault and cannot be undone. In the
// app, the owner has buttons for it.
func registerWhole(server *mcp.Server, s *vault.Store, git *backup.Worker) {
	register(server, s, own{name: "clear_trash", scopes: []string{scopePurge, scopeRead},
		description: "Delete everything in the trash for good. Ask the owner first. Needs the current cursor from a list_trash without a folder."},
		func(a access, in purgeArgs) (tools.Fields, error) {
			if !in.Confirm || in.Cursor <= 0 {
				return nil, failure("confirmation_required", "Ask the owner, then set confirm and expectedCursor.")
			}
			if err := a.store.ClearTrashAt(in.Cursor); err != nil {
				if errors.Is(err, vault.ErrStale) {
					return nil, failure("stale_cursor", "The vault changed. Look at list_trash again.")
				}
				return nil, err
			}
			return tools.Fields{"ok": true}, nil
		})
	register(server, s, own{name: "git_status", scopes: []string{scopeGit}, readOnly: true,
		description: "Get the state of the vault's checkpoints and of the sync with its Git remote."},
		func(access, struct{}) (tools.Fields, error) { return tools.Fields{"status": git.Status()}, nil })
	register(server, s, own{name: "git_sync", scopes: []string{scopeGit},
		description: "Make a checkpoint and sync with the Git remote. Only confirm after the owner agreed to the pending changes in git_status."},
		func(a access, in syncArgs) (tools.Fields, error) {
			if err := git.Sync(a.ctx, in.Confirm); err != nil {
				return nil, &tools.Problem{Code: "git_sync_failed", Message: "The sync did not finish. See status.", Details: tools.Fields{"status": git.Status()}}
			}
			return tools.Fields{"status": git.Status()}, nil
		})
}
