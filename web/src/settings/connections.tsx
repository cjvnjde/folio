import type { AIConfig, ConnectionStatus } from '../api'

interface ConnectionState {
  source?: 'env' | 'settings'
  status?: ConnectionStatus
  local?: boolean
}

/** Whether any AI provider or MCP server needs attention in Settings. */
export function aiNeedsAttention(ai: AIConfig) {
  return (
    (ai.providers ?? []).some((p) => p.status !== 'active') ||
    (ai.allServers ?? []).some((s) => s.status && s.status !== 'active')
  )
}

/** Status badge shared by AI provider and MCP server rows. */
export function statusBadge(item: ConnectionState, missingLabel: string) {
  if (item.status === 'duplicate') return <span className="conn-tag is-danger">Off · duplicate</span>
  if (item.status === 'key_missing') return <span className="conn-tag is-warn">{missingLabel}</span>
  if (item.status === 'blocked') return <span className="conn-tag is-danger">Off · blocked</span>
  if (item.source === 'env') return <span className="conn-tag">From server</span>
  if (item.local) return <span className="conn-tag is-accent">Local</span>
  return null
}

/** Storage/backup note shared by AI provider and MCP server settings pages. */
export function secretsNote(what: string, protectedByKey?: boolean) {
  return protectedByKey
    ? `${what} added here are encrypted with your server’s secrets key.`
    : `${what} added here are stored on your server and included in full data-folder backups unless SECRETS_KEY_FILE is kept outside it.`
}
