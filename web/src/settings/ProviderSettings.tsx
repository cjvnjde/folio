import { useRef, useState, type FormEvent } from 'react'
import { addProvider, deleteProvider, updateProvider, type AIConfig, type ProviderInfo } from '../api'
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

  function closeAdd() {
    setAdding(false)
    addButton.current?.focus()
  }

  async function remove(p: ProviderInfo) {
    setBusy(true)
    setError('')
    try {
      onSave(await deleteProvider(p.id))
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
      {providers.map((p) =>
        p.source === 'env' ? (
          <StaticConnectionRow
            key={p.id || 'env-default'}
            name={p.name}
            host={p.host}
            badge={statusBadge(p, 'Key needed')}
            issue={p.issue}
          />
        ) : (
          <EditableProviderRow
            key={p.id}
            provider={p}
            localHosts={config.localHosts}
            disabled={busy}
            onSave={onSave}
            onRemove={() => void remove(p)}
          />
        ),
      )}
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
            onChange={(e) => setKey(e.target.value)}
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
          onChange={(e) => setUrl(e.target.value)}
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
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </label>
      {error && (
        <div role="alert" className="conn-notice is-danger">
          {error}
        </div>
      )}
      <ConnectionActions saving={saving} saveLabel="Add provider" savingLabel="Adding…" onCancel={onCancel} />
    </form>
  )
}

function EditableProviderRow({
  provider,
  localHosts,
  disabled,
  onSave,
  onRemove,
}: {
  provider: ProviderInfo
  localHosts?: string[]
  disabled: boolean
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

  const savedUrl = (provider.url ?? '').replace(/\/+$/, '')
  const urlChanged = url.trim().replace(/\/+$/, '') !== savedUrl
  const needsKey = urlChanged || provider.status === 'key_missing'

  function syncFromProps() {
    setName(provider.name)
    setUrl(provider.url ?? '')
    setKey('')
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
      onSave(next)
      setKey('')
      setPassword('')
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
            onChange={(e) => setKey(e.target.value)}
            required={needsKey}
          />
        </label>
      </div>
      <label className="conn-field">
        API address
        <input
          aria-label={`API address of ${provider.name}`}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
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
      <ConnectionActions
        hint={urlChanged ? 'Password required' : 'Renaming keeps your saved key and models'}
        saving={saving}
        onCancel={reset}
      />
    </EditableConnectionRow>
  )
}
