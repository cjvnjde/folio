import { useState, type FormEvent } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight, Plus, X } from 'lucide-react'
import { addMCPServer, deleteMCPServer, updateMCPServer, type AIConfig, type ServerInfo } from '../api'
import { errorMessage } from '../lib/errors'
import { notify } from '../ui/Toasts'
import './connections.css'

interface Props {
  config: AIConfig
  onSave: (config: AIConfig) => void
}

function statusBadge(s: ServerInfo) {
  if (s.status === 'duplicate') return <span className="conn-tag is-danger">Off · duplicate</span>
  if (s.status === 'key_missing') return <span className="conn-tag is-warn">Token needed</span>
  if (s.status === 'blocked') return <span className="conn-tag is-danger">Off · blocked</span>
  if (s.source === 'env') return <span className="conn-tag">From server</span>
  if (s.local) return <span className="conn-tag is-accent">Local</span>
  return null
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
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function remove(s: ServerInfo) {
    if (!s.id) return
    setBusy(true)
    setError('')
    try {
      onSave(await deleteMCPServer(s.id))
      notify(`Removed @${s.name}`)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="conn-page">
      <div className="conn-head">
        <span>MCP servers</span>
        <button
          type="button"
          className="icon"
          aria-label="Add MCP server"
          title="Add MCP server"
          disabled={busy}
          onClick={() => {
            setAdding((v) => !v)
            setError('')
          }}
        >
          <Plus />
        </button>
      </div>

      {adding && (
        <AddServerForm
          localHosts={config.localHosts}
          onCancel={() => setAdding(false)}
          onAdded={(next, name) => {
            onSave(next)
            setAdding(false)
            notify(`Added @${name}`)
          }}
        />
      )}

      {error && (
        <div role="alert" className="conn-notice is-danger">
          {error}
        </div>
      )}

      {servers.length === 0 ? (
        <p className="conn-empty">
          No MCP servers yet. Click + to connect one, or mention it with @ in chat.
        </p>
      ) : (
        <ul className="conn-list">
          {servers.map((s) =>
            s.source !== 'settings' || !s.id ? (
              <li key={s.id || s.name}>
                <div className="conn-row">
                  <div className="conn-static">
                    <span className="conn-name">@{s.name}</span>
                    <span className="conn-host">{s.host}</span>
                  </div>
                  {statusBadge(s)}
                </div>
              </li>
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
        </ul>
      )}

      <small className="conn-note">
        Mention a server with @name in chat.{' '}
        {config.secretsProtected
          ? 'Tokens added here are encrypted with your server’s secrets key.'
          : 'Tokens added here are stored on your server and included in full data-folder backups unless SECRETS_KEY_FILE is kept outside it.'}
      </small>
    </div>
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
    <form className="conn-form is-inline" onSubmit={(e) => void submit(e)}>
      <div className="conn-grid">
        <label className="conn-field">
          Name (used after @)
          <input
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
            placeholder="Authorization: Bearer"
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
      <div className="conn-actions">
        <button type="button" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={saving}>
          {saving ? 'Adding…' : 'Add server'}
        </button>
      </div>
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

  function reset() {
    setName(server.name)
    setUrl(server.url ?? '')
    setToken('')
    setHeader(server.header ?? '')
    setAllow((server.allow ?? []).join(', '))
    setPassword('')
    setError('')
    setOpen(false)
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
      onSave(next)
      setToken('')
      setPassword('')
      setOpen(false)
      notify(`Saved @${name.trim()}`)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Collapsible.Root render={<li />} open={open} onOpenChange={setOpen}>
      <div className="conn-row">
        <Collapsible.Trigger className="conn-open">
          <ChevronRight size={14} />
          <span className="conn-name">@{server.name}</span>
          <span className="conn-host">{server.host}</span>
        </Collapsible.Trigger>
        {statusBadge(server)}
        <button
          type="button"
          className="icon"
          disabled={disabled || saving}
          aria-label={`Remove ${server.name}`}
          title="Remove"
          onClick={onRemove}
        >
          <X />
        </button>
      </div>
      <Collapsible.Panel className="settings-fold">
        <form className="conn-form is-fold" onSubmit={(e) => void submit(e)}>
          {server.issue && (
            <div className={`conn-notice ${server.status === 'key_missing' ? 'is-warn' : 'is-danger'}`}>
              {server.issue}
            </div>
          )}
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
              Token {urlChanged ? '(cleared on address change)' : '(leave blank to keep)'}
              <input
                type="password"
                aria-label={`Token of ${server.name}`}
                autoComplete="new-password"
                placeholder={
                  urlChanged || !server.hasKey || server.status === 'key_missing'
                    ? 'Optional token'
                    : '•••••••• (saved)'
                }
                value={token}
                onChange={(e) => setToken(e.target.value)}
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
                placeholder="Authorization: Bearer"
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
          <div className="conn-actions">
            <button type="button" disabled={saving} onClick={reset}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </Collapsible.Panel>
    </Collapsible.Root>
  )
}
