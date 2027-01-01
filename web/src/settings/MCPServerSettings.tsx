import { useRef, useState, type FormEvent, useId } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight } from 'lucide-react'
import {
  addMCPServer,
  deleteMCPServer,
  testMCPServer,
  updateMCPServer,
  type AIConfig,
  type MCPToolInfo,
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

function toggleAllowTool(raw: string, toolName: string): string {
  const list = parseAllow(raw)
  const next = list.includes(toolName) ? list.filter((t) => t !== toolName) : [...list, toolName]
  return next.join(', ')
}

function withServerTools(config: AIConfig, server: ServerInfo, tools: MCPToolInfo[]): AIConfig {
  const matches = (s: ServerInfo) => (server.id ? s.id === server.id : s.name === server.name)
  const updateList = (list?: ServerInfo[]) => list?.map((s) => (matches(s) ? { ...s, tools } : s))
  return {
    ...config,
    allServers: updateList(config.allServers),
    servers: updateList(config.servers),
  }
}

function toolsCountLabel(tools?: MCPToolInfo[]): string {
  if (!tools) return 'Tools'
  return `${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`
}

function ServerToolsList({
  tools,
  allow,
  onToggleAllow,
}: {
  tools?: MCPToolInfo[]
  allow: string[]
  onToggleAllow?: (toolName: string) => void
}) {
  if (tools === undefined) {
    return (
      <div className="mcp-tools-empty">No tools loaded yet. Click Test to fetch this server’s tools.</div>
    )
  }
  if (tools.length === 0) {
    return <div className="mcp-tools-empty">This server offers no tools.</div>
  }
  return (
    <ul className="mcp-tools-list">
      {tools.map((tool) => {
        const allowed = allow.includes(tool.name)
        return (
          <li key={tool.name} className="mcp-tool-item">
            <div className="mcp-tool-main">
              <div className="mcp-tool-name">{tool.name}</div>
              {tool.description && (
                <div className="mcp-tool-desc" title={tool.description}>
                  {tool.description}
                </div>
              )}
            </div>
            {tool.readOnly ? (
              <span className="mcp-tool-pill is-ro" title="Read-only tools run without asking">
                Read-only
              </span>
            ) : onToggleAllow ? (
              <button
                type="button"
                className={allowed ? 'mcp-tool-pill is-allowed' : 'mcp-tool-pill is-allow-btn'}
                aria-pressed={allowed}
                aria-label={`${allowed ? 'Disallow' : 'Allow'} ${tool.name} without asking`}
                title={allowed ? 'Click to ask before running' : 'Click to allow without asking'}
                onClick={() => onToggleAllow(tool.name)}
              >
                {allowed ? 'Allowed' : 'Ask first'}
              </button>
            ) : (
              <span className={allowed ? 'mcp-tool-pill is-allowed is-static' : 'mcp-tool-pill is-ro'}>
                {allowed ? 'Allowed' : 'Ask first'}
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function StaticServerRow({
  server,
  testState,
  onTest,
}: {
  server: ServerInfo
  testState?: TestState
  onTest: () => void
}) {
  const [toolsOpen, setToolsOpen] = useState(false)
  const rowKey = server.id || server.name
  const inactive = !!server.status && server.status !== 'active'
  return (
    <StaticConnectionRow
      settingId={`mcp-${rowKey}`}
      name={`@${server.name}`}
      host={server.host}
      badge={statusBadge(server, 'Token needed')}
      extra={
        !inactive && (
          <button
            type="button"
            className="conn-count-btn"
            aria-expanded={toolsOpen}
            aria-label={`Tools of @${server.name}`}
            onClick={() => setToolsOpen((v) => !v)}
          >
            {toolsCountLabel(server.tools)}
          </button>
        )
      }
      testState={testState}
      onTest={onTest}
      testLabel={`Test @${server.name}`}
      testDisabled={inactive}
    >
      {!inactive && (
        <Collapsible.Root open={toolsOpen} onOpenChange={setToolsOpen}>
          <Collapsible.Panel className="settings-fold">
            <div className="mcp-static-tools">
              <ServerToolsList tools={server.tools} allow={server.allow ?? []} />
            </div>
          </Collapsible.Panel>
        </Collapsible.Root>
      )}
    </StaticConnectionRow>
  )
}

/** Add, edit or remove MCP servers that the assistant can connect to. */
export function MCPServerSettings({ config, onSave }: Props) {
  const servers = config.allServers ?? config.servers ?? []
  const configRef = useRef(config)
  configRef.current = config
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
        const testRow = () =>
          void test(rowKey, () => testMCPServer({ id, name: s.name })).then((res) => {
            if (res?.ok) onSave(withServerTools(configRef.current, s, res.tools ?? []))
          })
        return s.source !== 'settings' || !id ? (
          <StaticServerRow key={rowKey} server={s} testState={tests[rowKey]} onTest={testRow} />
        ) : (
          <EditableServerRow
            key={id}
            server={s}
            localHosts={config.localHosts}
            rowTest={tests[rowKey]}
            onRowTest={testRow}
            onClearRowTest={() => clearTest(rowKey)}
            onToolsUpdated={(tools) => onSave(withServerTools(configRef.current, s, tools))}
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
  const [discoveredTools, setDiscoveredTools] = useState<MCPToolInfo[]>()
  const test = useTest('tool')

  function clearTest() {
    test.clear()
    setDiscoveredTools(undefined)
  }

  async function runTest() {
    if (!url.trim() || !password) return test.refuse('Enter the server URL and Folio password to test.')
    setError('')
    const res = await test.run(() =>
      testMCPServer({
        name: name.trim(),
        url: url.trim(),
        token: token.trim(),
        header: header.trim(),
        password,
      }),
    )
    if (res?.ok) setDiscoveredTools(res.tools ?? [])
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
      <Failed error={error} />
      <TestStatusLine state={test.state} />
      {discoveredTools !== undefined && (
        <div className="mcp-tools-box">
          <div className="mcp-tools-head">
            <span className="mcp-tools-heading">Tools ({discoveredTools.length})</span>
            {discoveredTools.length > 0 && <span className="mcp-tools-hint">Click to toggle allow</span>}
          </div>
          <ServerToolsList
            tools={discoveredTools}
            allow={parseAllow(allow)}
            onToggleAllow={(toolName) => setAllow((prev) => toggleAllowTool(prev, toolName))}
          />
        </div>
      )}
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
  onToolsUpdated,
  onSave,
  onRemove,
}: {
  server: ServerInfo
  localHosts?: string[]
  rowTest?: TestState
  onRowTest: () => void
  onClearRowTest: () => void
  onToolsUpdated: (tools: MCPToolInfo[]) => void
  onSave: (config: AIConfig) => void
  onRemove: () => void
}) {
  const [open, setOpen] = useState(server.status !== 'active')
  const [toolsOpen, setToolsOpen] = useState(false)
  const [previewTools, setPreviewTools] = useState<MCPToolInfo[]>()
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
  const shownTools = previewTools ?? server.tools

  function clearFormTest() {
    formTest.clear()
    setPreviewTools(undefined)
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
    if ((urlChanged || headerChanged) && !password)
      return formTest.refuse('Enter your Folio password to test URL or header changes.')
    if (needsToken && !token.trim()) return formTest.refuse('Enter a new token to test.')
    setError('')
    const testingSaved = !urlChanged && !headerChanged && !token.trim()
    const res = await formTest.run(() =>
      testMCPServer(
        testingSaved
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
    if (res?.ok) {
      const fresh = res.tools ?? []
      if (testingSaved) {
        setPreviewTools(undefined)
        onToolsUpdated(fresh)
      } else {
        setPreviewTools(fresh)
      }
      setToolsOpen(true)
    }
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
      clearFormTest()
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
      badge={
        <>
          {!open && (!server.status || server.status === 'active') && !!server.tools?.length && (
            <span className="conn-tag">{toolsCountLabel(server.tools)}</span>
          )}
          {statusBadge(server, 'Token needed')}
        </>
      }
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
              clearFormTest()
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
      <Collapsible.Root className="mcp-tools-box" open={toolsOpen} onOpenChange={setToolsOpen}>
        <div className="mcp-tools-head">
          <Collapsible.Trigger className="mcp-tools-toggle">
            <ChevronRight size={13} />
            <span>{shownTools !== undefined ? `Tools (${shownTools.length})` : 'Tools'}</span>
          </Collapsible.Trigger>
          {toolsOpen && !!shownTools?.length && <span className="mcp-tools-hint">Click to toggle allow</span>}
        </div>
        <Collapsible.Panel className="settings-fold">
          <ServerToolsList
            tools={shownTools}
            allow={allowList}
            onToggleAllow={(toolName) => setAllow((prev) => toggleAllowTool(prev, toolName))}
          />
        </Collapsible.Panel>
      </Collapsible.Root>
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
