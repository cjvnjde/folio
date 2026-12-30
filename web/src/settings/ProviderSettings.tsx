import { useRef, useState, type FormEvent } from 'react'
import {
  addProvider,
  deleteProvider,
  testProvider,
  updateProvider,
  type AIConfig,
  type ProviderInfo,
} from '../api'
import { errorMessage } from '../lib/errors'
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

function localHint(hosts?: string[]) {
  if (!hosts?.length) return 'Public HTTPS address, usually ending in /v1.'
  return `HTTPS address (usually ending in /v1). Allowed local hosts: ${hosts.join(', ')}.`
}

/** Add, edit or remove AI providers. Env providers are read-only; Settings providers require password on add or address change. */
export function ProviderSettings({ config, onSave }: Props) {
  const providers = config.providers ?? []
  const addButton = useRef<HTMLButtonElement>(null)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tests, setTests] = useState<Record<string, TestState>>({})

  function closeAdd() {
    setAdding(false)
    addButton.current?.focus()
  }

  async function runRowTest(p: ProviderInfo) {
    const key = p.id || 'env-default'
    setTests((prev) => ({ ...prev, [key]: { status: 'testing' } }))
    try {
      const res = await testProvider({ id: p.id })
      setTests((prev) => ({ ...prev, [key]: formatTestResult(res, 'model') }))
    } catch (failure) {
      setTests((prev) => ({ ...prev, [key]: { status: 'error', text: errorMessage(failure) } }))
    }
  }

  async function remove(p: ProviderInfo) {
    setBusy(true)
    setError('')
    try {
      onSave(await deleteProvider(p.id))
      setTests((prev) => {
        const next = { ...prev }
        delete next[p.id || 'env-default']
        return next
      })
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
            name={p.name}
            host={p.host}
            badge={statusBadge(p, 'Key needed')}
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
            onClearRowTest={() =>
              setTests((prev) => {
                if (!(rowKey in prev)) return prev
                const next = { ...prev }
                delete next[rowKey]
                return next
              })
            }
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
  const [key, setKey] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [testState, setTestState] = useState<TestState>()

  async function runTest() {
    if (!url.trim() || !key.trim() || !password) {
      setTestState({
        status: 'error',
        text: 'Enter the API address, API key, and Folio password to test.',
      })
      return
    }
    setTestState({ status: 'testing' })
    setError('')
    try {
      const res = await testProvider({ url: url.trim(), key: key.trim(), password })
      setTestState(formatTestResult(res, 'model'))
    } catch (failure) {
      setTestState({ status: 'error', text: errorMessage(failure) })
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      const next = await addProvider({ name: name.trim(), url: url.trim(), key: key.trim(), password })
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
          API key
          <input
            type="password"
            aria-label="Provider API key"
            placeholder="sk-…"
            autoComplete="new-password"
            value={key}
            onChange={(e) => {
              setKey(e.target.value)
              setTestState(undefined)
            }}
            required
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
            setTestState(undefined)
          }}
          required
        />
        <small>{localHint(localHosts)}</small>
      </label>
      <label className="conn-field">
        Folio password
        <input
          type="password"
          aria-label="Folio password"
          placeholder="Required to add a provider"
          autoComplete="current-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value)
            setTestState(undefined)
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
  const [open, setOpen] = useState(provider.status !== 'active')
  const [name, setName] = useState(provider.name)
  const [url, setUrl] = useState(provider.url ?? '')
  const [key, setKey] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [formTest, setFormTest] = useState<TestState>()

  const savedUrl = (provider.url ?? '').replace(/\/+$/, '')
  const urlChanged = url.trim().replace(/\/+$/, '') !== savedUrl
  const needsKey = urlChanged || provider.status === 'key_missing'

  function syncFromProps() {
    setName(provider.name)
    setUrl(provider.url ?? '')
    setKey('')
    setPassword('')
    setError('')
    setFormTest(undefined)
  }

  function reset() {
    syncFromProps()
    setOpen(false)
  }

  function toggle(next: boolean) {
    if (next) syncFromProps()
    else setFormTest(undefined)
    setOpen(next)
  }

  async function runFormTest() {
    if (urlChanged && (!key.trim() || !password)) {
      setFormTest({
        status: 'error',
        text: 'Enter the new API key and Folio password to test the changed address.',
      })
      return
    }
    if (!urlChanged && !key.trim() && provider.status === 'key_missing') {
      setFormTest({ status: 'error', text: 'Enter a new API key to test.' })
      return
    }
    setFormTest({ status: 'testing' })
    setError('')
    try {
      const payload =
        !urlChanged && !key.trim()
          ? { id: provider.id }
          : { id: provider.id, url: url.trim(), key: key.trim(), password: urlChanged ? password : '' }
      const res = await testProvider(payload)
      setFormTest(formatTestResult(res, 'model'))
    } catch (failure) {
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
        key: key.trim(),
        password: urlChanged ? password : '',
      })
      const saved = next.providers?.find((p) => p.id === provider.id)
      setName(saved?.name ?? name.trim())
      setUrl(saved?.url ?? url.trim())
      onClearRowTest()
      onSave(next)
      setKey('')
      setPassword('')
      setFormTest(undefined)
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
      open={open}
      onOpenChange={toggle}
      name={provider.name}
      host={provider.host}
      badge={statusBadge(provider, 'Key needed')}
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
          API key {needsKey ? '(required)' : '(leave blank to keep)'}
          <input
            type="password"
            aria-label={`API key of ${provider.name}`}
            autoComplete="new-password"
            placeholder={needsKey ? 'Enter new API key' : '•••••••• (saved)'}
            value={key}
            onChange={(e) => {
              setKey(e.target.value)
              setFormTest(undefined)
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
            setFormTest(undefined)
          }}
          required
        />
        <small>{localHint(localHosts)}</small>
      </label>
      {urlChanged && (
        <>
          <div className="conn-notice is-warn">
            Changing the address deletes the stored API key. Enter the new key and your Folio password.
          </div>
          <label className="conn-field">
            Folio password
            <input
              type="password"
              aria-label={`Folio password to update ${provider.name}`}
              autoComplete="current-password"
              placeholder="Required to change the address"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value)
                setFormTest(undefined)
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
        hint={urlChanged ? 'Password required' : 'Renaming keeps your saved key and models'}
        saving={saving}
        onCancel={reset}
        testing={formTest?.status === 'testing'}
        onTest={() => void runFormTest()}
      />
    </EditableConnectionRow>
  )
}
