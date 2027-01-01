import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { Collapsible } from '@base-ui/react/collapsible'
import { Activity, ChevronRight, LoaderCircle, Plus, X } from 'lucide-react'
import type { AIConfig, ConnectionStatus, ConnectionTestResult } from '../api'
import { errorMessage } from '../lib/errors'
import { forInputMethod } from '../ui/inputMethod'
import { Confirm } from '../ui/Confirm'
import { notify } from '../ui/Toasts'

export type TestState =
  { status: 'testing' } | { status: 'ok'; text: string } | { status: 'error'; text: string }

/** Formats a connection test response as a quiet single-line status. */
function formatTestResult(result: ConnectionTestResult, unit: 'model' | 'tool' | 'result'): TestState {
  if (!result.ok) {
    return { status: 'error', text: result.error || 'Connection failed.' }
  }
  const count = result.count ?? 0
  const label = `${count} ${unit}${count === 1 ? '' : 's'}`
  const latency = result.latencyMs !== undefined ? ` · ${result.latencyMs} ms` : ''
  return { status: 'ok', text: `Connected · ${label}${latency}` }
}

/** Quiet single-line connection test feedback beneath a row or inside a form. */
export function TestStatusLine({ state, indented }: { state?: TestState; indented?: boolean }) {
  if (!state) return null
  const cls = state.status === 'ok' ? 'is-ok' : state.status === 'error' ? 'is-danger' : 'is-testing'
  return (
    <div role="status" className={`conn-test-status ${cls}${indented ? ' is-indented' : ''}`}>
      {state.status === 'testing' && <LoaderCircle size={12} className="spinner" aria-hidden="true" />}
      <span>{state.status === 'testing' ? 'Testing connection…' : state.text}</span>
    </div>
  )
}

/** An error of a form or a page, where the owner looks when something failed. */
export function Failed({ error }: { error: string }) {
  if (!error) return null
  return (
    <div role="alert" className="conn-notice is-danger">
      {error}
    </div>
  )
}

/** The test of one connection. Its answer counts only until something else is typed or tested. */
export function useTest(unit: 'model' | 'tool' | 'result') {
  const [state, setState] = useState<TestState>()
  const latest = useRef(0)
  function clear() {
    latest.current++
    setState(undefined)
  }
  /** Says what is missing for a test. */
  function refuse(text: string) {
    latest.current++
    setState({ status: 'error', text })
  }
  async function run(ask: () => Promise<ConnectionTestResult>): Promise<ConnectionTestResult | undefined> {
    const own = ++latest.current
    setState({ status: 'testing' })
    let raw: ConnectionTestResult | undefined
    let result: TestState
    try {
      raw = await ask()
      result = formatTestResult(raw, unit)
    } catch (failure) {
      result = { status: 'error', text: errorMessage(failure) }
    }
    if (latest.current !== own) return undefined
    setState(result)
    return raw
  }
  return { state, testing: state?.status === 'testing', clear, refuse, run }
}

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

/** Traps Escape inside an inline form or its row, so it closes the form instead of the Settings sub-page or dialog. */
export function handleFormEscape(e: KeyboardEvent, onCancel: () => void) {
  if (e.key !== 'Escape' || forInputMethod(e)) return
  e.preventDefault()
  e.stopPropagation()
  onCancel()
}

/** Deletes a saved key or token, which the form can otherwise only replace. */
export function RemoveKey({ of, remove }: { of: string; remove: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="conn-link is-danger"
      aria-label={`Remove ${of}`}
      disabled={busy}
      onClick={() => {
        setBusy(true)
        void remove().finally(() => setBusy(false))
      }}
    >
      Remove
    </button>
  )
}

/** What the pages for AI providers and MCP servers do alike: opening the form for a new one, testing and removing one. */
export function useConnections(unit: 'model' | 'tool', onSave: (config: AIConfig) => void) {
  const addButton = useRef<HTMLButtonElement>(null)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<{
    key: string
    name: string
    /** What goes with it, and what stays. */
    about: string
    run: () => Promise<AIConfig>
  }>()
  const [tests, setTests] = useState<Record<string, TestState>>({})
  const testSeq = useRef<Record<string, number>>({})

  const toggleAdd = () => setAdding((v) => !v)

  function closeAdd() {
    setAdding(false)
    addButton.current?.focus()
  }

  function clearTest(key: string) {
    testSeq.current[key] = (testSeq.current[key] ?? 0) + 1
    setTests((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  async function test(
    key: string,
    run: () => Promise<ConnectionTestResult>,
  ): Promise<ConnectionTestResult | undefined> {
    const seq = (testSeq.current[key] = (testSeq.current[key] ?? 0) + 1)
    setTests((prev) => ({ ...prev, [key]: { status: 'testing' } }))
    try {
      const res = await run()
      if (testSeq.current[key] !== seq) return undefined
      setTests((prev) => ({ ...prev, [key]: formatTestResult(res, unit) }))
      return res
    } catch (failure) {
      if (testSeq.current[key] !== seq) return undefined
      setTests((prev) => ({ ...prev, [key]: { status: 'error', text: errorMessage(failure) } }))
      return undefined
    }
  }

  const question = removing && (
    <Confirm
      title={`Remove ${removing.name}?`}
      action="Remove"
      destructive
      confirm={async () => {
        onSave(await removing.run())
        clearTest(removing.key)
        notify(`Removed ${removing.name}`)
        // The row is gone, and so is what had the focus before.
        flushSync(() => setRemoving(undefined))
        addButton.current?.focus()
      }}
      close={() => setRemoving(undefined)}
    >
      {removing.about}
    </Confirm>
  )

  return { addButton, adding, question, tests, toggleAdd, closeAdd, clearTest, test, remove: setRemoving }
}

/** Shared page layout for AI Providers and MCP Servers settings sub-pages. */
export function ConnectionPage({
  settingId,
  canManage,
  addLabel,
  addButtonRef,
  onToggleAdd,
  addForm,
  question,
  empty,
  emptyText,
  note,
  children,
}: {
  settingId?: string
  canManage?: boolean
  addLabel: string
  addButtonRef: RefObject<HTMLButtonElement | null>
  onToggleAdd: () => void
  addForm?: ReactNode
  question: ReactNode
  empty: boolean
  emptyText: string
  note: ReactNode
  children: ReactNode
}) {
  return (
    <div className="conn-page" data-setting-id={settingId}>
      <div className="conn-head">
        <span>Connected</span>
        {canManage && (
          <button
            ref={addButtonRef}
            type="button"
            className="icon"
            aria-label={addLabel}
            title={addLabel}
            onClick={onToggleAdd}
          >
            <Plus />
          </button>
        )}
      </div>

      {addForm}
      {question}

      {!empty ? (
        <ul className="conn-list">{children}</ul>
      ) : (
        !addForm && <p className="conn-empty">{emptyText}</p>
      )}

      <small className="conn-note">{note}</small>
    </div>
  )
}

/** Read-only row for environment-configured providers or MCP servers. */
export function StaticConnectionRow({
  settingId,
  name,
  host,
  badge,
  extra,
  issue,
  testState,
  onTest,
  testLabel,
  testDisabled,
  children,
}: {
  settingId?: string
  name: string
  host: string
  badge: ReactNode
  extra?: ReactNode
  issue?: string
  testState?: TestState
  onTest?: () => void
  testLabel?: string
  testDisabled?: boolean
  children?: ReactNode
}) {
  const testing = testState?.status === 'testing'
  return (
    <li data-setting-id={settingId}>
      <div className="conn-row">
        <div className="conn-static">
          <span className="conn-name">{name}</span>
          <span className="conn-host">{host}</span>
        </div>
        {badge}
        {extra}
        {onTest && (
          <button
            type="button"
            className="icon"
            disabled={testDisabled || testing}
            aria-label={testLabel ?? `Test ${name}`}
            title="Test connection"
            onClick={onTest}
          >
            {testing ? <LoaderCircle className="spinner" /> : <Activity />}
          </button>
        )}
      </div>
      {issue && <div className="conn-notice is-warn">{issue}</div>}
      <TestStatusLine state={testState} />
      {children}
    </li>
  )
}

/** Expandable editable row shared by Settings-managed AI providers and MCP servers. */
export function EditableConnectionRow({
  settingId,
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
  testState,
  onTest,
  testLabel,
  testDisabled,
  children,
}: {
  settingId?: string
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
  testState?: TestState
  onTest?: () => void
  testLabel?: string
  testDisabled?: boolean
  children: ReactNode
}) {
  const testing = testState?.status === 'testing'
  const trigger = useRef<HTMLButtonElement>(null)
  function closeForm() {
    onOpenChange(false)
    trigger.current?.focus()
  }
  return (
    <Collapsible.Root
      render={<li data-setting-id={settingId} />}
      open={open}
      onOpenChange={onOpenChange}
      onKeyDown={open ? (e) => handleFormEscape(e, closeForm) : undefined}
    >
      <div className="conn-row">
        <Collapsible.Trigger ref={trigger} className="settings-unfold">
          <ChevronRight size={14} />
          <span className="conn-name">{name}</span>
          <span className="conn-host">{host}</span>
        </Collapsible.Trigger>
        {badge}
        {onTest && (
          <button
            type="button"
            className="icon"
            disabled={testDisabled || testing}
            aria-label={testLabel ?? `Test ${name}`}
            title="Test connection"
            onClick={onTest}
          >
            {testing ? <LoaderCircle className="spinner" /> : <Activity />}
          </button>
        )}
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
      {!open && <TestStatusLine state={testState} indented />}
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
  saveDisabled,
  saveLabel = 'Save',
  savingLabel = 'Saving…',
  onCancel,
  testing,
  onTest,
  testDisabled,
}: {
  hint?: string
  saving: boolean
  /** There is nothing to save. */
  saveDisabled?: boolean
  saveLabel?: string
  savingLabel?: string
  onCancel: () => void
  testing?: boolean
  onTest?: () => void
  testDisabled?: boolean
}) {
  return (
    <div className="conn-actions">
      {onTest && (
        <button
          type="button"
          className="conn-test-btn"
          disabled={saving || testing || testDisabled}
          onClick={onTest}
        >
          {testing ? (
            <LoaderCircle size={13} className="spinner" aria-hidden="true" />
          ) : (
            <Activity size={13} aria-hidden="true" />
          )}
          <span>{testing ? 'Testing…' : 'Test'}</span>
        </button>
      )}
      {hint && <span className="muted">{hint}</span>}
      <button type="button" disabled={saving} onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" className="primary" disabled={saving || saveDisabled}>
        {saving ? savingLabel : saveLabel}
      </button>
    </div>
  )
}
