import { useRef, useState, type FormEvent } from 'react'
import { addMCPServer, deleteMCPServer, updateMCPServer, type AIConfig, type ServerInfo } from '../api'
import { errorMessage } from '../lib/errors'
import { notify } from '../ui/Toasts'
import {
  ConnectionActions,
  ConnectionPage,
  EditableConnectionRow,
  StaticConnectionRow,
  handleFormEscape,
  secretsNote,
  statusBadge,
} from './connections'
import './connections.css'

interface Props {
  config: AIConfig
  onSave: (config: AIConfig) => void
}

function parseAllow(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function sameList(a: string[], b: string[]) {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/** Add, edit or remove MCP servers that the assistant can connect to. */
export function MCPServerSettings({ config, onSave }: Props) {
  const servers = config.allServers ?? config.servers ?? []
  const addButton = useRef<HTMLButtonElement>(null)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function closeAdd() {
    setAdding(false)
    addButton.current?.focus()
  }

  async function remove(s: ServerInfo) {
    if (!s.id) return
    setBusy(true)
    setError('')
    try {
      onSave(await deleteMCPServer(s.id))
      notify(`Removed @${s.name}`)
      addButton.current?.focus()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ConnectionPage
      canManage={config.canManage}
      addLabel="Add MCP server"
      addButtonRef={addButton}
      busy={busy}
      onToggleAdd={() => {
        setAdding((v) => !v)
        setError('')
      }}
      addForm={
        adding && (
          <AddServerForm
            localHosts={config.localHosts}
            onCancel={closeAdd}
            onAdded={(next, name) => {
              onSave(next)
              closeAdd()
              notify(`Added @${name}`)
            }}
          />
        )
      }
      error={error}
      empty={servers.length === 0}
      emptyText={
        config.canManage
          ? 'No MCP servers yet. Click + to connect one, or mention it with @ in chat.'
          : 'No MCP servers configured.'
      }
      note={<>Mention a server with @name in chat. {secretsNote('Tokens', config.secretsProtected)}</>}
    >
      {servers.map((s) =>
        s.source !== 'settings' || !s.id ? (
          <StaticConnectionRow
            key={s.id || s.name}
            name={`@${s.name}`}
            host={s.host}
            badge={statusBadge(s, 'Token needed')}
          />
        ) : (
          <EditableServerRow
            key={s.id}
            server={s}
            localHosts={config.localHosts}
            disabled={busy}
            onSave={onSave}
            onRemove={() => void remove(s)}
          />
        ),
      )}
    </ConnectionPage>
  )
}

function AddServerForm({
  localHosts,
  onCancel,
  onAdded,
}: {
  localHosts?: string[]
  onCancel: () => void
  onAdded: (config: AIConfig, name: string) => void
}) {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [header, setHeader] = useState('')
  const [allow, setAllow] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      const next = await addMCPServer({
        name: name.trim(),
        url: url.trim(),
        token: token.trim(),
        header: header.trim(),
        allow: parseAllow(allow),
        password,
      })
      onAdded(next, name.trim())
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="conn-form is-inline"
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => handleFormEscape(e, onCancel)}
    >
      <div className="conn-grid">
        <label className="conn-field">
          Name (used after @)
          <input
            autoFocus
            aria-label="MCP server name"
            placeholder="e.g. github, linear"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>
        <label className="conn-field">
          Token (optional)
          <input
            type="password"
            aria-label="MCP server token"
            placeholder="Bearer token"
            autoComplete="new-password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
      </div>
      <label className="conn-field">
        Server URL
        <input
          aria-label="MCP server URL"
          placeholder="https://mcp.example.org/mcp"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        {!!localHosts?.length && <small>Allowed local hosts: {localHosts.join(', ')}</small>}
      </label>
      <div className="conn-grid">
        <label className="conn-field">
          Auth header (optional)
          <input
            aria-label="Auth header"
            placeholder="X-API-Key (blank: Authorization: Bearer)"
            value={header}
            onChange={(e) => setHeader(e.target.value)}
          />
        </label>
        <label className="conn-field">
          Allow without asking (tools)
          <input
            aria-label="Tools allowed without asking"
            placeholder="tool_a, tool_b"
            value={allow}
            onChange={(e) => setAllow(e.target.value)}
          />
        </label>
      </div>
      <label className="conn-field">
        Folio password
        <input
          type="password"
          aria-label="Folio password"
          placeholder="Required to add an MCP server"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </label>
      {error && (
        <div role="alert" className="conn-notice is-danger">
          {error}
        </div>
      )}
      <ConnectionActions saving={saving} saveLabel="Add server" savingLabel="Adding…" onCancel={onCancel} />
    </form>
  )
}

function EditableServerRow({
  server,
  localHosts,
  disabled,
  onSave,
  onRemove,
}: {
  server: ServerInfo
  localHosts?: string[]
  disabled: boolean
  onSave: (config: AIConfig) => void
  onRemove: () => void
}) {
  const [open, setOpen] = useState(server.status !== 'active')
  const [name, setName] = useState(server.name)
  const [url, setUrl] = useState(server.url ?? '')
  const [token, setToken] = useState('')
  const [header, setHeader] = useState(server.header ?? '')
  const [allow, setAllow] = useState((server.allow ?? []).join(', '))
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const savedUrl = (server.url ?? '').replace(/\/+$/, '')
  const urlChanged = url.trim().replace(/\/+$/, '') !== savedUrl
  const headerChanged = header.trim() !== (server.header ?? '')
  const allowList = parseAllow(allow)
  const allowChanged = !sameList(allowList, server.allow ?? [])
  const needsPassword = urlChanged || headerChanged || allowChanged
  const needsToken = server.status === 'key_missing' && !urlChanged

  function syncFromProps() {
    setName(server.name)
    setUrl(server.url ?? '')
    setToken('')
    setHeader(server.header ?? '')
    setAllow((server.allow ?? []).join(', '))
    setPassword('')
    setError('')
  }

  function reset() {
    syncFromProps()
    setOpen(false)
  }

  function toggle(next: boolean) {
    if (next) syncFromProps()
    setOpen(next)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!server.id) return
    setSaving(true)
    setError('')
    try {
      const next = await updateMCPServer(server.id, {
        name: name.trim(),
        url: url.trim(),
        token: token.trim(),
        header: header.trim(),
        allow: allowList,
        password: needsPassword ? password : '',
      })
      const saved = next.allServers?.find((s) => s.id === server.id)
      setName(saved?.name ?? name.trim())
      setUrl(saved?.url ?? url.trim())
      setHeader(saved?.header ?? header.trim())
      setAllow((saved?.allow ?? allowList).join(', '))
      onSave(next)
      setToken('')
      setPassword('')
      setOpen(false)
      notify(`Saved @${saved?.name ?? name.trim()}`)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <EditableConnectionRow
      open={open}
      onOpenChange={toggle}
      name={`@${server.name}`}
      host={server.host}
      badge={statusBadge(server, 'Token needed')}
      removeLabel={`Remove ${server.name}`}
      disabled={disabled || saving}
      onRemove={onRemove}
      status={server.status}
      issue={server.issue}
      onSubmit={(e) => void submit(e)}
    >
      <div className="conn-grid">
        <label className="conn-field">
          Name (used after @)
          <input
            aria-label={`Name of ${server.name}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>
        <label className="conn-field">
          Token{' '}
          {needsToken ? '(required)' : urlChanged ? '(cleared on address change)' : '(leave blank to keep)'}
          <input
            type="password"
            aria-label={`Token of ${server.name}`}
            autoComplete="new-password"
            placeholder={
              needsToken
                ? 'Enter new token'
                : urlChanged || !server.hasKey
                  ? 'Optional token'
                  : '•••••••• (saved)'
            }
            value={token}
            onChange={(e) => setToken(e.target.value)}
            required={needsToken}
          />
        </label>
      </div>
      <label className="conn-field">
        Server URL
        <input
          aria-label={`URL of ${server.name}`}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        {!!localHosts?.length && <small>Allowed local hosts: {localHosts.join(', ')}</small>}
      </label>
      <div className="conn-grid">
        <label className="conn-field">
          Auth header (optional)
          <input
            aria-label={`Auth header of ${server.name}`}
            placeholder="X-API-Key (blank: Authorization: Bearer)"
            value={header}
            onChange={(e) => setHeader(e.target.value)}
          />
        </label>
        <label className="conn-field">
          Allow without asking (tools)
          <input
            aria-label={`Tools allowed for ${server.name}`}
            placeholder="tool_a, tool_b"
            value={allow}
            onChange={(e) => setAllow(e.target.value)}
          />
        </label>
      </div>
      {needsPassword && (
        <>
          {urlChanged && (
            <div className="conn-notice is-warn">
              Changing the address drops any saved token. Enter a token if the new address needs one, plus
              your Folio password.
            </div>
          )}
          <label className="conn-field">
            Folio password
            <input
              type="password"
              aria-label={`Folio password to update ${server.name}`}
              autoComplete="current-password"
              placeholder="Required for URL, header, or allow-list changes"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
        </>
      )}
      {error && (
        <div role="alert" className="conn-notice is-danger">
          {error}
        </div>
      )}
      <ConnectionActions saving={saving} onCancel={reset} />
    </EditableConnectionRow>
  )
}
