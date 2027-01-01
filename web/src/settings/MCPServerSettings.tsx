import { useState, type FormEvent, useId } from 'react'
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
  Failed,
  StaticConnectionRow,
  TestStatusLine,
  handleFormEscape,
  RemoveKey,
  secretsNote,
  statusBadge,
  useConnections,
  useTest,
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
  const { addButton, adding, question, tests, toggleAdd, closeAdd, clearTest, test, remove } = useConnections(
    'tool',
    onSave,
  )

  return (
    <ConnectionPage
      settingId="mcp-servers"
      canManage={config.canManage}
      addLabel="Add MCP server"
      addButtonRef={addButton}
      onToggleAdd={toggleAdd}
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
      question={question}
      empty={servers.length === 0}
      emptyText={
        config.canManage
          ? 'No MCP servers yet. Click + to connect one, or mention it with @ in chat.'
          : 'No MCP servers configured.'
      }
      note={<>Mention a server with @name in chat. {secretsNote('Tokens', config.secretsProtected)}</>}
    >
      {servers.map((s) => {
        const { id } = s
        const rowKey = id || s.name
        const testRow = () => void test(rowKey, () => testMCPServer({ id, name: s.name }))
        return s.source !== 'settings' || !id ? (
          <StaticConnectionRow
            key={rowKey}
            settingId={`mcp-${rowKey}`}
            name={`@${s.name}`}
            host={s.host}
            badge={statusBadge(s, 'Token needed')}
            testState={tests[rowKey]}
            onTest={testRow}
            testLabel={`Test @${s.name}`}
            testDisabled={!!s.status && s.status !== 'active'}
          />
        ) : (
          <EditableServerRow
            key={id}
            server={s}
            localHosts={config.localHosts}
            rowTest={tests[rowKey]}
            onRowTest={testRow}
            onClearRowTest={() => clearTest(rowKey)}
            onSave={onSave}
            onRemove={() =>
              remove({
                key: rowKey,
                name: '@' + s.name,
                about: 'Its address and token are deleted. The server itself stays as it is.',
                run: () => deleteMCPServer(id),
              })
            }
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
  const test = useTest('tool')

  async function runTest() {
    if (!url.trim() || !password) return test.refuse('Enter the server URL and Folio password to test.')
    setError('')
    await test.run(() =>
      testMCPServer({
        name: name.trim(),
        url: url.trim(),
        token: token.trim(),
        header: header.trim(),
        password,
      }),
    )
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
              test.clear()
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
            test.clear()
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
              test.clear()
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
            test.clear()
          }}
          required
        />
      </label>
      <Failed error={error} />
      <TestStatusLine state={test.state} />
      <ConnectionActions
        saving={saving}
        saveLabel="Add server"
        savingLabel="Adding…"
        onCancel={onCancel}
        testing={test.testing}
        onTest={() => void runTest()}
      />
    </form>
  )
}

function EditableServerRow({
  server,
  localHosts,
  rowTest,
  onRowTest,
  onClearRowTest,
  onSave,
  onRemove,
}: {
  server: ServerInfo
  localHosts?: string[]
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
  const formTest = useTest('tool')
  const tokenField = useId()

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
    formTest.clear()
  }

  function reset() {
    syncFromProps()
    setOpen(false)
  }

  function toggle(next: boolean) {
    if (next) syncFromProps()
    else formTest.clear()
    setOpen(next)
  }

  async function runFormTest() {
    if ((urlChanged || headerChanged) && !password)
      return formTest.refuse('Enter your Folio password to test URL or header changes.')
    if (needsToken && !token.trim()) return formTest.refuse('Enter a new token to test.')
    setError('')
    await formTest.run(() =>
      testMCPServer(
        !urlChanged && !headerChanged && !token.trim()
          ? { id: server.id }
          : {
              id: server.id,
              name: name.trim(),
              url: url.trim(),
              token: token.trim(),
              header: header.trim(),
              password: urlChanged || headerChanged ? password : '',
            },
      ),
    )
  }

  // Only the token goes. What else was typed is still to be saved.
  async function removeToken() {
    setError('')
    try {
      onSave(
        await updateMCPServer(server.id!, {
          name: server.name,
          url: server.url ?? '',
          header: server.header,
          allow: server.allow,
          clearToken: true,
        }),
      )
      onClearRowTest()
      formTest.clear()
      notify(`Removed the token of @${server.name}`)
    } catch (failure) {
      setError(errorMessage(failure))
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
      formTest.clear()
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
      disabled={saving}
      onRemove={onRemove}
      status={server.status}
      issue={server.issue}
      onSubmit={(e) => void submit(e)}
      testState={rowTest}
      onTest={onRowTest}
      testLabel={`Test @${server.name}`}
      testDisabled={saving || (!!server.status && server.status !== 'active')}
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
        <div className="conn-field">
          <span className="conn-field-head">
            <label htmlFor={tokenField}>
              Token{' '}
              {needsToken
                ? '(required)'
                : urlChanged
                  ? '(cleared on address change)'
                  : server.hasKey
                    ? '(leave blank to keep)'
                    : '(optional)'}
            </label>
            {server.hasKey && !urlChanged && (
              <RemoveKey of={`token of ${server.name}`} remove={removeToken} />
            )}
          </span>
          <PasswordInput
            id={tokenField}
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
              formTest.clear()
            }}
            required={needsToken}
          />
        </div>
      </div>
      <label className="conn-field">
        Server URL
        <input
          aria-label={`URL of ${server.name}`}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            formTest.clear()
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
              formTest.clear()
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
                formTest.clear()
              }}
              required
            />
          </label>
        </>
      )}
      <Failed error={error} />
      <TestStatusLine state={formTest.state} />
      <ConnectionActions
        saving={saving}
        onCancel={reset}
        testing={formTest.testing}
        onTest={() => void runFormTest()}
      />
    </EditableConnectionRow>
  )
}
