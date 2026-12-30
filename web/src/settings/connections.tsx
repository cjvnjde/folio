import type { FormEvent, KeyboardEvent, ReactNode, RefObject } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight, Plus, X } from 'lucide-react'
import type { AIConfig, ConnectionStatus } from '../api'
import { forInputMethod } from '../ui/inputMethod'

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

/** Traps Escape inside an inline connection form so it closes the form instead of the Settings sub-page. */
export function handleFormEscape(e: KeyboardEvent<HTMLFormElement>, onCancel: () => void) {
  if (e.key !== 'Escape' || forInputMethod(e)) return
  e.preventDefault()
  e.stopPropagation()
  onCancel()
}

/** Shared page layout for AI Providers and MCP Servers settings sub-pages. */
export function ConnectionPage({
  canManage,
  addLabel,
  addButtonRef,
  busy,
  onToggleAdd,
  addForm,
  error,
  empty,
  emptyText,
  note,
  children,
}: {
  canManage?: boolean
  addLabel: string
  addButtonRef: RefObject<HTMLButtonElement | null>
  busy: boolean
  onToggleAdd: () => void
  addForm?: ReactNode
  error: string
  empty: boolean
  emptyText: string
  note: ReactNode
  children: ReactNode
}) {
  return (
    <div className="conn-page">
      <div className="conn-head">
        <span>Connected</span>
        {canManage && (
          <button
            ref={addButtonRef}
            type="button"
            className="icon"
            aria-label={addLabel}
            title={addLabel}
            disabled={busy}
            onClick={onToggleAdd}
          >
            <Plus />
          </button>
        )}
      </div>

      {addForm}

      {error && (
        <div role="alert" className="conn-notice is-danger">
          {error}
        </div>
      )}

      {empty ? <p className="conn-empty">{emptyText}</p> : <ul className="conn-list">{children}</ul>}

      <small className="conn-note">{note}</small>
    </div>
  )
}

/** Read-only row for environment-configured providers or MCP servers. */
export function StaticConnectionRow({
  name,
  host,
  badge,
  issue,
}: {
  name: string
  host: string
  badge: ReactNode
  issue?: string
}) {
  return (
    <li>
      <div className="conn-row">
        <div className="conn-static">
          <span className="conn-name">{name}</span>
          <span className="conn-host">{host}</span>
        </div>
        {badge}
      </div>
      {issue && <div className="conn-notice is-warn">{issue}</div>}
    </li>
  )
}

/** Expandable editable row shared by Settings-managed AI providers and MCP servers. */
export function EditableConnectionRow({
  open,
  onOpenChange,
  name,
  host,
  badge,
  removeLabel,
  disabled,
  onRemove,
  status,
  issue,
  onSubmit,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  name: string
  host: string
  badge: ReactNode
  removeLabel: string
  disabled: boolean
  onRemove: () => void
  status?: ConnectionStatus
  issue?: string
  onSubmit: (e: FormEvent) => void
  children: ReactNode
}) {
  return (
    <Collapsible.Root render={<li />} open={open} onOpenChange={onOpenChange}>
      <div className="conn-row">
        <Collapsible.Trigger className="conn-open">
          <ChevronRight size={14} />
          <span className="conn-name">{name}</span>
          <span className="conn-host">{host}</span>
        </Collapsible.Trigger>
        {badge}
        <button
          type="button"
          className="icon"
          disabled={disabled}
          aria-label={removeLabel}
          title="Remove"
          onClick={onRemove}
        >
          <X />
        </button>
      </div>
      <Collapsible.Panel className="settings-fold">
        <form className="conn-form is-fold" onSubmit={onSubmit}>
          {issue && (
            <div className={`conn-notice ${status === 'key_missing' ? 'is-warn' : 'is-danger'}`}>{issue}</div>
          )}
          {children}
        </form>
      </Collapsible.Panel>
    </Collapsible.Root>
  )
}

/** Action footer shared by connection add and edit forms. */
export function ConnectionActions({
  hint,
  saving,
  saveLabel = 'Save',
  savingLabel = 'Saving…',
  onCancel,
}: {
  hint?: string
  saving: boolean
  saveLabel?: string
  savingLabel?: string
  onCancel: () => void
}) {
  return (
    <div className="conn-actions">
      {hint && <span className="muted">{hint}</span>}
      <button type="button" disabled={saving} onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" className="primary" disabled={saving}>
        {saving ? savingLabel : saveLabel}
      </button>
    </div>
  )
}
