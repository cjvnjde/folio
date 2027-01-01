import { useId, useRef, useState, type FormEvent } from 'react'
import { saveSearchSettings, testSearch, type SearchBackendKind } from '../api'
import { errorMessage } from '../lib/errors'
import { PasswordInput } from '../ui/PasswordInput'
import { Select } from '../ui/Select'
import { notify } from '../ui/Toasts'
import { webSearches } from './choices'
import { ConnectionActions, Failed, handleFormEscape, TestStatusLine, useTest } from './connections'
import type { SearchPart } from './SearchSettings'

const engines = [
  { value: 'parallel', label: 'parallel (default)' },
  { value: 'exa', label: 'exa' },
  { value: 'native', label: 'native' },
]

const modes = [
  { value: 'fast', label: 'fast' },
  { value: 'deep', label: 'deep' },
]

/** What the owner can change in the form. */
interface Fields {
  backend: SearchBackendKind
  url: string
  key: string
  engine: string
  mode: string
}

/** Where the assistant and agents search the web. */
export function WebSearchSettings({ config, settings, apply }: SearchPart) {
  const label = useId()
  const engineLabel = useId()
  const modeLabel = useId()
  // What is typed and not saved, over what is saved.
  const [draft, setDraft] = useState<Partial<Fields>>()
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const test = useTest('result')
  const row = useRef<HTMLDivElement>(null)

  const { backend, url, key, engine, mode }: Fields = {
    backend: settings.webBackend,
    url: settings.webUrl ?? '',
    key: '',
    engine: settings.openRouterEngine || 'parallel',
    mode: settings.openRouterMode || 'fast',
    ...draft,
  }
  const locked = !!settings.webFromEnv
  const needsKey = backend === 'brave' || backend === 'tavily' || backend === 'exa'
  const needsUrl = backend === 'searxng'
  const isOpenRouter = backend === 'openrouter'
  const isSaved = settings.webBackend === backend
  const hasKey = settings.webHasKey && !settings.webIssue && isSaved
  const needsPassword =
    (needsKey && key.trim() !== '') || (needsUrl && (url.trim() !== (settings.webUrl ?? '') || !isSaved))
  // An error is in the form if there is one, and otherwise below the control that failed.
  const form = !locked && (needsKey || needsUrl || isOpenRouter) && config.canManage
  const localHostsHint = config.localHosts?.length
    ? `Allowed local hosts: ${config.localHosts.join(', ')}.`
    : 'Public HTTPS endpoint, or add a local address to LOCAL_HOSTS on the server.'

  function edit(fields: Partial<Fields>) {
    setDraft({ ...draft, ...fields })
    test.clear()
  }

  function discard() {
    setDraft(undefined)
    setPassword('')
    setError('')
    test.clear()
  }

  // The form can be gone then, and the focus with it.
  function cancel() {
    discard()
    row.current?.querySelector('button')?.focus()
  }

  const typed = () => ({
    webBackend: backend,
    webUrl: needsUrl ? url.trim() : undefined,
    openRouterEngine: isOpenRouter ? engine : undefined,
    openRouterMode: isOpenRouter ? mode : undefined,
    password: needsPassword ? password : undefined,
  })

  async function save(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      apply(await saveSearchSettings({ ...typed(), webKey: needsKey ? key.trim() : undefined }))
      discard()
      notify('Saved web search settings')
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  async function switchTo(next: SearchBackendKind) {
    // A key is for one service only.
    edit({ backend: next, key: '' })
    setPassword('')
    setError('')
    // Without a key or an address, there is nothing more to fill in.
    if (next !== 'off' && next !== 'auto') return
    setSaving(true)
    try {
      apply(await saveSearchSettings({ webBackend: next }))
      setDraft(undefined)
    } catch (failure) {
      discard()
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  async function runTest() {
    setError('')
    await test.run(() =>
      testSearch({ kind: 'web', ...typed(), webKey: needsKey && key.trim() ? key.trim() : undefined }),
    )
  }

  return (
    <div className="settings-part" data-setting-id="search-web">
      <div className="settings-caption">Web search</div>
      <div className="settings-item">
        <div className="search-inline-row" ref={row}>
          <span id={label}>Web search provider</span>
          {locked ? (
            <span className="conn-tag">From server · {settings.webEnvLabel}</span>
          ) : (
            <Select
              aria-labelledby={label}
              value={backend}
              options={webSearches}
              disabled={!config.canManage || saving}
              onChange={(v) => void switchTo(v)}
            />
          )}
        </div>
        <small>
          {settings.webKillSwitch
            ? 'Disabled on the server via AI_SEARCH_URL=off.'
            : locked
              ? 'Configured in the server environment. Remove AI_SEARCH_URL / AI_SEARCH_API_KEY there to manage in Settings.'
              : backend === 'off'
                ? 'Web search is turned off. The assistant can still read URLs you share.'
                : backend === 'auto'
                  ? 'Uses native search on your active AI provider (OpenRouter, OpenAI, Gemini, or Anthropic) when supported.'
                  : backend === 'searxng'
                    ? `Self-hosted SearXNG JSON endpoint. ${localHostsHint}`
                    : backend === 'openrouter'
                      ? 'Uses your configured OpenRouter provider with custom search engine and speed.'
                      : `Uses ${webSearches.find((b) => b.value === backend)?.label} for assistant and MCP web_search.`}
        </small>
      </div>

      {form ? (
        <form
          className="search-subfields"
          onSubmit={(e) => void save(e)}
          // With nothing to discard, Escape leaves the page as everywhere else.
          onKeyDown={(e) => draft && handleFormEscape(e, cancel)}
        >
          {settings.webIssue && isSaved && <div className="conn-notice is-warn">{settings.webIssue}</div>}
          {needsKey && (
            <label className="conn-field">
              API key {hasKey ? '(leave blank to keep)' : ''}
              <PasswordInput
                aria-label="Web search API key"
                toggleLabel="API key"
                autoComplete="new-password"
                placeholder={hasKey ? '•••••••• (saved)' : 'Enter API key'}
                value={key}
                onChange={(e) => edit({ key: e.target.value })}
                required={!hasKey}
              />
            </label>
          )}
          {needsUrl && (
            <label className="conn-field">
              SearXNG endpoint URL
              <input
                type="url"
                aria-label="SearXNG endpoint URL"
                placeholder="https://search.example.com/search"
                value={url}
                onChange={(e) => edit({ url: e.target.value })}
                required
              />
            </label>
          )}
          {isOpenRouter && (
            <div className="conn-grid">
              <label className="conn-field">
                <span id={engineLabel}>Engine</span>
                <Select
                  aria-labelledby={engineLabel}
                  value={engine}
                  options={engines}
                  onChange={(engine) => edit({ engine })}
                />
              </label>
              <label className="conn-field">
                <span id={modeLabel}>Mode</span>
                <Select
                  aria-labelledby={modeLabel}
                  value={mode}
                  options={modes}
                  onChange={(mode) => edit({ mode })}
                />
              </label>
            </div>
          )}
          {needsPassword && (
            <label className="conn-field">
              Folio password
              <PasswordInput
                aria-label="Folio password for web search"
                toggleLabel="Folio password"
                autoComplete="current-password"
                placeholder="Required to save key or address changes"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  test.clear()
                }}
                required
              />
            </label>
          )}
          <Failed error={error} />
          <TestStatusLine state={test.state} />
          <ConnectionActions
            saving={saving}
            saveLabel="Save"
            savingLabel="Saving…"
            onCancel={cancel}
            testing={test.testing}
            onTest={() => void runTest()}
          />
        </form>
      ) : (
        <Failed error={error} />
      )}

      {((!locked && backend === 'auto') || (locked && !settings.webKillSwitch)) && config.canManage && (
        <div className="search-actions-row">
          <button type="button" className="secondary" disabled={test.testing} onClick={() => void runTest()}>
            Test search
          </button>
          <TestStatusLine state={test.state} />
        </div>
      )}
    </div>
  )
}
