import { useState, type FormEvent } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { ChevronRight, Plus, X } from 'lucide-react'
import { addProvider, deleteProvider, updateProvider, type AIConfig, type ProviderInfo } from '../api'
import { errorMessage } from '../lib/errors'
import { notify } from '../ui/Toasts'
import './connections.css'

interface Props {
  config: AIConfig
  onSave: (config: AIConfig) => void
}

function statusBadge(p: ProviderInfo) {
  if (p.status === 'duplicate') return <span className="conn-tag is-danger">Off · duplicate</span>
  if (p.status === 'key_missing') return <span className="conn-tag is-warn">Key needed</span>
  if (p.status === 'blocked') return <span className="conn-tag is-danger">Off · blocked</span>
  if (p.source === 'env') return <span className="conn-tag">From server</span>
  if (p.local) return <span className="conn-tag is-accent">Local</span>
  return null
}

function localHint(hosts?: string[]) {
  if (!hosts?.length) return 'Public HTTPS address, usually ending in /v1.'
  return `HTTPS address (usually ending in /v1). Allowed local hosts: ${hosts.join(', ')}.`
}

/** Add, edit or remove AI providers. Env providers are read-only; Settings providers require password on add or address change. */
export function ProviderSettings({ config, onSave }: Props) {
  const providers = config.providers ?? []
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function remove(p: ProviderInfo) {
    setBusy(true)
    setError('')
    try {
      onSave(await deleteProvider(p.id))
      notify(`Removed ${p.name}`)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="conn-page">
      <div className="conn-head">
        <span>AI providers</span>
        {config.canManage && (
          <button
            type="button"
            className="icon"
            aria-label="Add AI provider"
            title="Add AI provider"
            disabled={busy}
            onClick={() => {
              setAdding((v) => !v)
              setError('')
            }}
          >
            <Plus />
          </button>
        )}
      </div>

      {adding && (
        <AddProviderForm
          localHosts={config.localHosts}
          onCancel={() => setAdding(false)}
          onAdded={(next, name) => {
            onSave(next)
            setAdding(false)
            notify(`Added ${name}`)
          }}
        />
      )}

      {error && (
        <div role="alert" className="conn-notice is-danger">
          {error}
        </div>
      )}

      {providers.length === 0 ? (
        <p className="conn-empty">No AI providers yet. Click + to add one.</p>
      ) : (
        <ul className="conn-list">
          {providers.map((p) =>
            p.source === 'env' ? (
              <li key={p.id || 'env-default'}>
                <div className="conn-row">
                  <div className="conn-static">
                    <span className="conn-name">{p.name}</span>
                    <span className="conn-host">{p.host}</span>
                  </div>
                  {statusBadge(p)}
                </div>
                {p.issue && <div className="conn-notice is-warn">{p.issue}</div>}
              </li>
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
        </ul>
      )}

      <small className="conn-note">
        {config.secretsProtected
          ? 'API keys added here are encrypted with your server’s secrets key.'
          : 'API keys added here are stored on your server and included in full data-folder backups unless SECRETS_KEY_FILE is kept outside it.'}
      </small>
    </div>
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
    <form className="conn-form is-inline" onSubmit={(e) => void submit(e)}>
      <div className="conn-grid">
        <label className="conn-field">
          Name
          <input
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
      <div className="conn-actions">
        <button type="button" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={saving}>
          {saving ? 'Adding…' : 'Add provider'}
        </button>
      </div>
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

  function reset() {
    setName(provider.name)
    setUrl(provider.url ?? '')
    setKey('')
    setPassword('')
    setError('')
    setOpen(false)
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
      onSave(next)
      setKey('')
      setPassword('')
      setOpen(false)
      notify(`Saved ${name.trim()}`)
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
          <span className="conn-name">{provider.name}</span>
          <span className="conn-host">{provider.host}</span>
        </Collapsible.Trigger>
        {statusBadge(provider)}
        <button
          type="button"
          className="icon"
          disabled={disabled || saving}
          aria-label={`Remove ${provider.name}`}
          title="Remove"
          onClick={onRemove}
        >
          <X />
        </button>
      </div>
      <Collapsible.Panel className="settings-fold">
        <form className="conn-form is-fold" onSubmit={(e) => void submit(e)}>
          {provider.issue && (
            <div className={`conn-notice ${provider.status === 'key_missing' ? 'is-warn' : 'is-danger'}`}>
              {provider.issue}
            </div>
          )}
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
          <div className="conn-actions">
            <span className="muted">
              {urlChanged ? 'Password required' : 'Renaming keeps your saved key and models'}
            </span>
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
