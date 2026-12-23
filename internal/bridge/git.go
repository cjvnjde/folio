package bridge

import (
	"folio/internal/backup"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type syncArgs struct {
	Confirm bool `json:"confirm,omitempty"`
}

func registerGit(server *mcp.Server, s *vault.Store, git *backup.Worker) {
	register(server, s, permission{scopes: []string{scopeGit}, readOnly: true}, "git_status", "Get the vault checkpoint and remote sync status.", func(access, struct{}) result {
		return result{"status": git.Status()}
	})
	register(server, s, permission{scopes: []string{scopeGit}}, "git_sync", "Run a checkpoint and sync the configured Git remote. Only confirm after the owner approves pending changes in git_status.", func(a access, in syncArgs) result {
		if err := git.Sync(a.ctx, in.Confirm); err != nil {
			return result{"code": "git_sync_failed", "status": git.Status()}
		}
		return result{"status": git.Status()}
	})
}
