import { useRef, useState, type FormEvent } from 'react'
import {
  addProvider,
  deleteProvider,
  testProvider,
  updateProvider,
  type AIConfig,
  type ProviderInfo,
  type ProviderProtocol,
} from '../api'
import { errorMessage } from '../lib/errors'
import { PasswordInput } from '../ui/PasswordInput'
import { Select } from '../ui/Select'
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

const protocolOptions: readonly { value: ProviderProtocol; label: string }[] = [
  { value: 'auto', label: 'Auto-detect from URL' },
  { value: 'openai', label: 'OpenAI-compatible' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'anthropic', label: 'Anthropic (native)' },
  { value: 'gemini', label: 'Google Gemini (native)' },
]

function detectProtocol(rawURL: string): ProviderProtocol {
  try {
    const host = new URL(rawURL.trim()).hostname.toLowerCase()
    if (host === 'generativelanguage.googleapis.com') return 'gemini'
    if (host === 'api.anthropic.com') return 'anthropic'
    if (host === 'openrouter.ai') return 'openrouter'
  } catch {
    // Incomplete URL while typing; fall back to OpenAI-compatible.
  }
  return 'openai'
}

/** What Folio speaks with a provider at this address. */
const spoken = (protocol: ProviderProtocol, url: string) =>
  protocol === 'auto' ? detectProtocol(url) : protocol

function protocolLabel(protocol: ProviderProtocol): string {
  switch (protocol) {
    case 'gemini':
      return 'Google Gemini (native)'
    case 'anthropic':
      return 'Anthropic (native)'
    case 'openrouter':
      return 'OpenRouter'
    default:
      return 'OpenAI-compatible'
  }
}

function shortProtocol(protocol?: ProviderProtocol): string {
  switch (protocol) {
    case 'gemini':
      return 'Gemini'
    case 'anthropic':
      return 'Anthropic'
    case 'openrouter':
      return 'OpenRouter'
    default:
      return ''
  }
}

function providerBadges(p: ProviderInfo) {
  const status = statusBadge(p, 'Key needed')
  if (p.status !== 'active') return status
  const label = shortProtocol(p.resolvedProtocol)
  if (!label || p.name.toLowerCase() === label.toLowerCase()) return status
  return (
    <>
      <span className="conn-tag">{label}</span>
      {status}
    </>
  )
}

function localHint(hosts?: string[]) {
  if (!hosts?.length) return 'Public HTTPS address (OpenRouter, OpenAI, Anthropic, Gemini, or /v1).'
  return `HTTPS address. Allowed local hosts: ${hosts.join(', ')} (API key optional).`
}

function isLocalUrl(raw: string, hosts?: string[]) {
  if (!hosts?.length) return false
  try {
    const u = new URL(raw.trim())
    const port = u.port || (u.protocol === 'https:' ? '443' : '80')
    const host = u.hostname.toLowerCase().replace(/\.$/, '')
    const hp = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
    return hosts.includes(hp)
  } catch {
    return false
  }
}

function ProtocolRow({
  url,
  protocol,
  expanded,
  label,
  onToggle,
  onChange,
}: {
  url: string
  protocol: ProviderProtocol
  expanded: boolean
  label: string
  onToggle: () => void
  onChange: (next: ProviderProtocol) => void
}) {
  const effective = spoken(protocol, url)
  const prefix = protocol === 'auto' ? 'Detected' : 'Protocol'
  return (
    <>
      {url.trim() && (
        <span className="conn-detect">
          <span>
            {prefix}: {protocolLabel(effective)}
          </span>
          <button type="button" className="conn-detect-toggle" onClick={onToggle}>
            {expanded ? 'Hide' : 'Change'}
          </button>
        </span>
      )}
      {expanded && (
        <div className="conn-field conn-protocol-field">
          <span>Protocol</span>
          <Select
            aria-label={label}
            className="conn-protocol-select"
            value={protocol}
            options={protocolOptions}
            onChange={onChange}
          />
        </div>
      )}
    </>
  )
}

/** Add, edit or remove AI providers. Env providers are read-only; Settings providers require password on add or address change. */
export function ProviderSettings({ config, onSave }: Props) {
  const providers = config.providers ?? []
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

  async function runRowTest(p: ProviderInfo) {
    const key = p.id || 'env-default'
    const seq = (rowTestSeq.current[key] = (rowTestSeq.current[key] ?? 0) + 1)
    setTests((prev) => ({ ...prev, [key]: { status: 'testing' } }))
    try {
      const res = await testProvider({ id: p.id })
      if (rowTestSeq.current[key] !== seq) return
      setTests((prev) => ({ ...prev, [key]: formatTestResult(res, 'model') }))
    } catch (failure) {
      if (rowTestSeq.current[key] !== seq) return
      setTests((prev) => ({ ...prev, [key]: { status: 'error', text: errorMessage(failure) } }))
    }
  }

  async function remove(p: ProviderInfo) {
    setBusy(true)
    setError('')
    try {
      onSave(await deleteProvider(p.id))
      clearRowTest(p.id || 'env-default')
      notify(`Removed ${p.name}`)
      addButton.current?.focus()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ConnectionPage
      settingId="providers"
      canManage={config.canManage}
      addLabel="Add AI provider"
      addButtonRef={addButton}
      busy={busy}
      onToggleAdd={() => {
        setAdding((v) => !v)
        setError('')
      }}
      addForm={
        adding && (
          <AddProviderForm
            localHosts={config.localHosts}
            onCancel={closeAdd}
            onAdded={(next, name) => {
              onSave(next)
              closeAdd()
              notify(`Added ${name}`)
            }}
          />
        )
      }
      error={error}
      empty={providers.length === 0}
      emptyText={
        config.canManage ? 'No AI providers yet. Click + to add one.' : 'No AI providers configured.'
      }
      note={secretsNote('API keys', config.secretsProtected)}
    >
      {providers.map((p) => {
        const rowKey = p.id || 'env-default'
        return p.source === 'env' ? (
          <StaticConnectionRow
            key={rowKey}
            settingId={`provider-${rowKey}`}
            name={p.name}
            host={p.host}
            badge={providerBadges(p)}
            issue={p.issue}
            testState={tests[rowKey]}
            onTest={() => void runRowTest(p)}
            testLabel={`Test ${p.name}`}
            testDisabled={busy || p.status !== 'active'}
          />
        ) : (
          <EditableProviderRow
            key={p.id}
            provider={p}
            localHosts={config.localHosts}
            disabled={busy}
            rowTest={tests[rowKey]}
            onRowTest={() => void runRowTest(p)}
            onClearRowTest={() => clearRowTest(rowKey)}
            onSave={onSave}
            onRemove={() => void remove(p)}
          />
        )
      })}
    </ConnectionPage>
  )
}

function AddProviderForm({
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
  const [protocol, setProtocol] = useState<ProviderProtocol>('auto')
  const [showProtocol, setShowProtocol] = useState(false)
  const [key, setKey] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [testState, setTestState] = useState<TestState>()
  const testSeq = useRef(0)
  const localTarget = isLocalUrl(url, localHosts)

  function clearTest() {
    testSeq.current++
    setTestState(undefined)
  }

  async function runTest() {
    const seq = ++testSeq.current
    if (!url.trim() || (!localTarget && !key.trim()) || !password) {
      setTestState({
        status: 'error',
        text: localTarget
          ? 'Enter the API address and Folio password to test.'
          : 'Enter the API address, API key, and Folio password to test.',
      })
      return
    }
    setTestState({ status: 'testing' })
    setError('')
    try {
      const res = await testProvider({
        url: url.trim(),
        ...(protocol !== 'auto' ? { protocol } : {}),
        key: key.trim(),
        password,
      })
      if (testSeq.current !== seq) return
      setTestState(formatTestResult(res, 'model'))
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
      const next = await addProvider({
        name: name.trim(),
        url: url.trim(),
        ...(protocol !== 'auto' ? { protocol } : {}),
        key: key.trim(),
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
          Name
          <input
            autoFocus
            aria-label="Provider name"
            placeholder="e.g. openrouter, aistudio"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>
        <label className="conn-field">
          {localTarget ? 'API key (optional for local)' : 'API key'}
          <PasswordInput
            aria-label="Provider API key"
            toggleLabel="API key"
            placeholder={localTarget ? 'Optional for local server' : 'sk-…'}
            autoComplete="new-password"
            value={key}
            onChange={(e) => {
              setKey(e.target.value)
              clearTest()
            }}
            required={!localTarget}
          />
        </label>
      </div>
      <label className="conn-field">
        API address
        <input
          aria-label="Provider API address"
          placeholder="https://openrouter.ai/api/v1"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            clearTest()
          }}
          required
        />
        <small>{localHint(localHosts)}</small>
      </label>
      <ProtocolRow
        url={url}
        protocol={protocol}
        expanded={showProtocol}
        label="Provider protocol"
        onToggle={() => setShowProtocol((v) => !v)}
        onChange={(next) => {
          setProtocol(next)
          clearTest()
        }}
      />
      <label className="conn-field">
        Folio password
        <PasswordInput
          aria-label="Folio password"
          toggleLabel="Folio password"
          placeholder="Required to add a provider"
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
        saveLabel="Add provider"
        savingLabel="Adding…"
        onCancel={onCancel}
        testing={testState?.status === 'testing'}
        onTest={() => void runTest()}
      />
    </form>
  )
}

function EditableProviderRow({
  provider,
  localHosts,
  disabled,
  rowTest,
  onRowTest,
  onClearRowTest,
  onSave,
  onRemove,
}: {
  provider: ProviderInfo
  localHosts?: string[]
  disabled: boolean
  rowTest?: TestState
  onRowTest: () => void
  onClearRowTest: () => void
  onSave: (config: AIConfig) => void
  onRemove: () => void
}) {
  const savedProtocol: ProviderProtocol = provider.protocol || 'auto'
  const [open, setOpen] = useState(provider.status !== 'active')
  const [name, setName] = useState(provider.name)
  const [url, setUrl] = useState(provider.url ?? '')
  const [protocol, setProtocol] = useState<ProviderProtocol>(savedProtocol)
  const [showProtocol, setShowProtocol] = useState(savedProtocol !== 'auto')
  const [key, setKey] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [formTest, setFormTest] = useState<TestState>()
  const formTestSeq = useRef(0)

  const savedUrl = (provider.url ?? '').replace(/\/+$/, '')
  const urlChanged = url.trim().replace(/\/+$/, '') !== savedUrl
  const protocolChanged = protocol !== savedProtocol
  const localTarget = isLocalUrl(url, localHosts)
  const needsKey = urlChanged ? !localTarget : provider.status === 'key_missing'
  const keepsKey = !urlChanged && !!provider.hasKey

  function clearFormTest() {
    formTestSeq.current++
    setFormTest(undefined)
  }

  function syncFromProps() {
    const nextProt: ProviderProtocol = provider.protocol || 'auto'
    setName(provider.name)
    setUrl(provider.url ?? '')
    setProtocol(nextProt)
    setShowProtocol(nextProt !== 'auto')
    setKey('')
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
    if (urlChanged && ((needsKey && !key.trim()) || !password)) {
      setFormTest({
        status: 'error',
        text: `Enter ${needsKey ? 'the new API key and' : 'your'} Folio password to test the changed address.`,
      })
      return
    }
    if (needsKey && !key.trim()) {
      setFormTest({ status: 'error', text: 'Enter a new API key to test.' })
      return
    }
    setFormTest({ status: 'testing' })
    setError('')
    try {
      const payload =
        !urlChanged && !protocolChanged && !key.trim()
          ? { id: provider.id }
          : {
              id: provider.id,
              url: url.trim(),
              ...(protocol !== 'auto' || protocolChanged ? { protocol } : {}),
              key: key.trim(),
              password: urlChanged ? password : '',
            }
      const res = await testProvider(payload)
      if (formTestSeq.current !== seq) return
      setFormTest(formatTestResult(res, 'model'))
    } catch (failure) {
      if (formTestSeq.current !== seq) return
      setFormTest({ status: 'error', text: errorMessage(failure) })
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      const next = await updateProvider(provider.id, {
        name: name.trim(),
        url: url.trim(),
        ...(protocol !== 'auto' || savedProtocol !== 'auto' ? { protocol } : {}),
        key: key.trim(),
        password: urlChanged ? password : '',
      })
      const saved = next.providers?.find((p) => p.id === provider.id)
      const nextProt: ProviderProtocol = saved?.protocol || 'auto'
      setName(saved?.name ?? name.trim())
      setUrl(saved?.url ?? url.trim())
      setProtocol(nextProt)
      setShowProtocol(nextProt !== 'auto')
      onClearRowTest()
      onSave(next)
      setKey('')
      setPassword('')
      clearFormTest()
      setOpen(false)
      notify(`Saved ${saved?.name ?? name.trim()}`)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <EditableConnectionRow
      settingId={`provider-${provider.id}`}
      open={open}
      onOpenChange={toggle}
      name={provider.name}
      host={provider.host}
      badge={providerBadges(provider)}
      removeLabel={`Remove ${provider.name}`}
      disabled={disabled || saving}
      onRemove={onRemove}
      status={provider.status}
      issue={provider.issue}
      onSubmit={(e) => void submit(e)}
      testState={rowTest}
      onTest={onRowTest}
      testLabel={`Test ${provider.name}`}
      testDisabled={disabled || saving || provider.status !== 'active'}
    >
      <div className="conn-grid">
        <label className="conn-field">
          Name
          <input
            aria-label={`Name of ${provider.name}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>
        <label className="conn-field">
          API key {needsKey ? '(required)' : keepsKey ? '(leave blank to keep)' : '(optional for local)'}
          <PasswordInput
            aria-label={`API key of ${provider.name}`}
            toggleLabel="API key"
            autoComplete="new-password"
            placeholder={
              needsKey ? 'Enter new API key' : keepsKey ? '•••••••• (saved)' : 'Optional for local server'
            }
            value={key}
            onChange={(e) => {
              setKey(e.target.value)
              clearFormTest()
            }}
            required={needsKey}
          />
        </label>
      </div>
      <label className="conn-field">
        API address
        <input
          aria-label={`API address of ${provider.name}`}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            clearFormTest()
          }}
          required
        />
        <small>{localHint(localHosts)}</small>
      </label>
      <ProtocolRow
        url={url}
        protocol={protocol}
        expanded={showProtocol}
        label={`Protocol of ${provider.name}`}
        onToggle={() => setShowProtocol((v) => !v)}
        onChange={(next) => {
          setProtocol(next)
          clearFormTest()
        }}
      />
      {urlChanged && (
        <>
          <div className="conn-notice is-warn">
            Changing the address {provider.hasKey && 'deletes the stored API key and '}clears saved models for
            this provider. Enter {needsKey && 'the new key and '}your Folio password.
          </div>
          <label className="conn-field">
            Folio password
            <PasswordInput
              aria-label={`Folio password to update ${provider.name}`}
              toggleLabel="Folio password"
              autoComplete="current-password"
              placeholder="Required to change the address"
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
        hint={
          urlChanged
            ? 'Password required'
            : spoken(protocol, url) !== spoken(savedProtocol, url)
              ? 'Changing protocol clears saved models for this provider'
              : 'Renaming keeps your saved key and models'
        }
        saving={saving}
        onCancel={reset}
        testing={formTest?.status === 'testing'}
        onTest={() => void runFormTest()}
      />
    </EditableConnectionRow>
  )
}
