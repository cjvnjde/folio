import { useRef, useState, type FormEvent } from 'react'
import {
  addMCPServer,
  deleteMCPServer,
  testMCPServer,
  updateMCPServer,
  type AIConfig,
  type ServerInfo,
} from '../api'
import { errorMessage } from '../lib/errors'
import { PasswordInput } from '../ui/PasswordInput'
import { notify } from '../ui/Toasts'
import {
  ConnectionActions,
  ConnectionPage,
  EditableConnectionRow,
  StaticConnectionRow,
  TestStatusLine,
  formatTestResult,
  handleFormEscape,
  secretsNote,
  statusBadge,
  type TestState,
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
  const [tests, setTests] = useState<Record<string, TestState>>({})
  const rowTestSeq = useRef<Record<string, number>>({})

  function clearRowTest(key: string) {
    rowTestSeq.current[key] = (rowTestSeq.current[key] ?? 0) + 1
    setTests((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  function closeAdd() {
    setAdding(false)
    addButton.current?.focus()
  }

  async function runRowTest(s: ServerInfo) {
    const key = s.id || s.name
    const seq = (rowTestSeq.current[key] = (rowTestSeq.current[key] ?? 0) + 1)
    setTests((prev) => ({ ...prev, [key]: { status: 'testing' } }))
    try {
      const res = await testMCPServer({ id: s.id, name: s.name })
      if (rowTestSeq.current[key] !== seq) return
      setTests((prev) => ({ ...prev, [key]: formatTestResult(res, 'tool') }))
    } catch (failure) {
      if (rowTestSeq.current[key] !== seq) return
      setTests((prev) => ({ ...prev, [key]: { status: 'error', text: errorMessage(failure) } }))
    }
  }

  async function remove(s: ServerInfo) {
    if (!s.id) return
    setBusy(true)
    setError('')
    try {
      onSave(await deleteMCPServer(s.id))
      clearRowTest(s.id || s.name)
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
      settingId="mcp-servers"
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
      {servers.map((s) => {
        const rowKey = s.id || s.name
        return s.source !== 'settings' || !s.id ? (
          <StaticConnectionRow
            key={rowKey}
            settingId={`mcp-${rowKey}`}
            name={`@${s.name}`}
            host={s.host}
            badge={statusBadge(s, 'Token needed')}
            testState={tests[rowKey]}
            onTest={() => void runRowTest(s)}
            testLabel={`Test @${s.name}`}
            testDisabled={busy || (!!s.status && s.status !== 'active')}
          />
        ) : (
          <EditableServerRow
            key={s.id}
            server={s}
            localHosts={config.localHosts}
            disabled={busy}
            rowTest={tests[rowKey]}
            onRowTest={() => void runRowTest(s)}
            onClearRowTest={() => clearRowTest(rowKey)}
            onSave={onSave}
            onRemove={() => void remove(s)}
          />
        )
      })}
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
  const [testState, setTestState] = useState<TestState>()
  const testSeq = useRef(0)

  function clearTest() {
    testSeq.current++
    setTestState(undefined)
  }

  async function runTest() {
    const seq = ++testSeq.current
    if (!url.trim() || !password) {
      setTestState({ status: 'error', text: 'Enter the server URL and Folio password to test.' })
      return
    }
    setTestState({ status: 'testing' })
    setError('')
    try {
      const res = await testMCPServer({
        name: name.trim(),
        url: url.trim(),
        token: token.trim(),
        header: header.trim(),
        password,
      })
      if (testSeq.current !== seq) return
      setTestState(formatTestResult(res, 'tool'))
    } catch (failure) {
      if (testSeq.current !== seq) return
      setTestState({ status: 'error', text: errorMessage(failure) })
    }
  }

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
          <PasswordInput
            aria-label="MCP server token"
            toggleLabel="token"
            placeholder="Bearer token"
            autoComplete="new-password"
            value={token}
            onChange={(e) => {
              setToken(e.target.value)
              clearTest()
            }}
          />
        </label>
      </div>
      <label className="conn-field">
        Server URL
        <input
          aria-label="MCP server URL"
          placeholder="https://mcp.example.org/mcp"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            clearTest()
          }}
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
            onChange={(e) => {
              setHeader(e.target.value)
              clearTest()
            }}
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
        <PasswordInput
          aria-label="Folio password"
          toggleLabel="Folio password"
          placeholder="Required to add an MCP server"
          autoComplete="current-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value)
            clearTest()
          }}
          required
        />
      </label>
      {error && (
        <div role="alert" className="conn-notice is-danger">
          {error}
        </div>
      )}
      <TestStatusLine state={testState} />
      <ConnectionActions
        saving={saving}
        saveLabel="Add server"
        savingLabel="Adding…"
        onCancel={onCancel}
        testing={testState?.status === 'testing'}
        onTest={() => void runTest()}
      />
    </form>
  )
}

function EditableServerRow({
  server,
  localHosts,
  disabled,
  rowTest,
  onRowTest,
  onClearRowTest,
  onSave,
  onRemove,
}: {
  server: ServerInfo
  localHosts?: string[]
  disabled: boolean
  rowTest?: TestState
  onRowTest: () => void
  onClearRowTest: () => void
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
  const [formTest, setFormTest] = useState<TestState>()
  const formTestSeq = useRef(0)

  const savedUrl = (server.url ?? '').replace(/\/+$/, '')
  const urlChanged = url.trim().replace(/\/+$/, '') !== savedUrl
  const headerChanged = header.trim() !== (server.header ?? '')
  const allowList = parseAllow(allow)
  const allowChanged = !sameList(allowList, server.allow ?? [])
  const needsPassword = urlChanged || headerChanged || allowChanged
  const needsToken = server.status === 'key_missing' && !urlChanged

  function clearFormTest() {
    formTestSeq.current++
    setFormTest(undefined)
  }

  function syncFromProps() {
    setName(server.name)
    setUrl(server.url ?? '')
    setToken('')
    setHeader(server.header ?? '')
    setAllow((server.allow ?? []).join(', '))
    setPassword('')
    setError('')
    clearFormTest()
  }

  function reset() {
    syncFromProps()
    setOpen(false)
  }

  function toggle(next: boolean) {
    if (next) syncFromProps()
    else clearFormTest()
    setOpen(next)
  }

  async function runFormTest() {
    const seq = ++formTestSeq.current
    if ((urlChanged || headerChanged) && !password) {
      setFormTest({ status: 'error', text: 'Enter your Folio password to test URL or header changes.' })
      return
    }
    if (needsToken && !token.trim()) {
      setFormTest({ status: 'error', text: 'Enter a new token to test.' })
      return
    }
    setFormTest({ status: 'testing' })
    setError('')
    try {
      const payload =
        !urlChanged && !headerChanged && !token.trim()
          ? { id: server.id }
          : {
              id: server.id,
              name: name.trim(),
              url: url.trim(),
              token: token.trim(),
              header: header.trim(),
              password: urlChanged || headerChanged ? password : '',
            }
      const res = await testMCPServer(payload)
      if (formTestSeq.current !== seq) return
      setFormTest(formatTestResult(res, 'tool'))
    } catch (failure) {
      if (formTestSeq.current !== seq) return
      setFormTest({ status: 'error', text: errorMessage(failure) })
    }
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
      onClearRowTest()
      onSave(next)
      setToken('')
      setPassword('')
      clearFormTest()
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
      settingId={`mcp-${server.id || server.name}`}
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
      testState={rowTest}
      onTest={onRowTest}
      testLabel={`Test @${server.name}`}
      testDisabled={disabled || saving || (!!server.status && server.status !== 'active')}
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
          <PasswordInput
            aria-label={`Token of ${server.name}`}
            toggleLabel="token"
            autoComplete="new-password"
            placeholder={
              needsToken
                ? 'Enter new token'
                : urlChanged || !server.hasKey
                  ? 'Optional token'
                  : '•••••••• (saved)'
            }
            value={token}
            onChange={(e) => {
              setToken(e.target.value)
              clearFormTest()
            }}
            required={needsToken}
          />
        </label>
      </div>
      <label className="conn-field">
        Server URL
        <input
          aria-label={`URL of ${server.name}`}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            clearFormTest()
          }}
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
            onChange={(e) => {
              setHeader(e.target.value)
              clearFormTest()
            }}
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
            <PasswordInput
              aria-label={`Folio password to update ${server.name}`}
              toggleLabel="Folio password"
              autoComplete="current-password"
              placeholder="Required for URL, header, or allow-list changes"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value)
                clearFormTest()
              }}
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
      <TestStatusLine state={formTest} />
      <ConnectionActions
        saving={saving}
        onCancel={reset}
        testing={formTest?.status === 'testing'}
        onTest={() => void runFormTest()}
      />
    </EditableConnectionRow>
  )
}
