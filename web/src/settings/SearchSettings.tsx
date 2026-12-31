import { useEffect, useId, useState, type FormEvent } from 'react'
import {
  cancelSearchReindex,
  clearSearchIndex,
  getSearchStatus,
  reindexSearch,
  saveSearchSettings,
  testSearch,
  type AIConfig,
  type SearchBackendKind,
  type SearchIndexStatus,
  type SearchSettingsView,
} from '../api'
import { errorMessage } from '../lib/errors'
import { shortModelName } from '../lib/modelName'
import type { Session } from '../session/session'
import { Select } from '../ui/Select'
import { notify } from '../ui/Toasts'
import { useStableCallback } from '../ui/useStableCallback'
import { ConnectionActions, TestStatusLine, secretsNote, type TestState } from './connections'
import { useCatalog } from './useCatalog'
import './connections.css'
import './search-settings.css'

const WEB_BACKENDS: { value: SearchBackendKind; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'auto', label: 'Auto (AI provider)' },
  { value: 'brave', label: 'Brave Search' },
  { value: 'searxng', label: 'SearXNG' },
  { value: 'tavily', label: 'Tavily' },
  { value: 'exa', label: 'Exa' },
  { value: 'openrouter', label: 'OpenRouter' },
]

const OR_ENGINES = [
  { value: 'parallel', label: 'parallel (default)' },
  { value: 'exa', label: 'exa' },
  { value: 'native', label: 'native' },
]

const OR_MODES = [
  { value: 'fast', label: 'fast' },
  { value: 'deep', label: 'deep' },
]

function backendNeedsKey(kind: SearchBackendKind) {
  return kind === 'brave' || kind === 'tavily' || kind === 'exa'
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatSearchTest(res: {
  ok: boolean
  count?: number
  latencyMs?: number
  error?: string
}): TestState {
  if (!res.ok) return { status: 'error', text: res.error || 'Search test failed.' }
  const count = res.count ?? 0
  const label = `${count} ${count === 1 ? 'result' : 'results'}`
  const latency = res.latencyMs !== undefined ? ` · ${res.latencyMs} ms` : ''
  return { status: 'ok', text: `Connected · ${label}${latency}` }
}

function labelForModel(ref: string, providerNames: Map<string, string>) {
  if (!ref) return 'Off (offline lexical only)'
  const sep = ref.indexOf('::')
  if (sep > 0) {
    const pid = ref.slice(0, sep)
    const raw = ref.slice(sep + 2)
    const pname = providerNames.get(pid)
    if (pname) return `${pname} · ${shortModelName(raw)}`
    return shortModelName(raw)
  }
  return shortModelName(ref)
}

interface Props {
  session: Session
  onSave: (config: AIConfig) => void
}

/** Stacked sections for Web search, Academic papers, and Vault semantic search (Prototype A). */
export function SearchSettings({ session, onSave }: Props) {
  const config = session.ai
  const catalog = useCatalog(session, onSave)
  const webLabel = useId()
  const orEngineLabel = useId()
  const orModeLabel = useId()
  const semanticLabel = useId()

  const [settings, setSettings] = useState<SearchSettingsView>(
    () => config.search ?? { webBackend: 'auto', papersEnabled: true },
  )
  const [index, setIndex] = useState<SearchIndexStatus>()
  const [loadError, setLoadError] = useState('')

  // Web search draft fields
  const [webBackend, setWebBackend] = useState<SearchBackendKind>(settings.webBackend)
  const [webUrl, setWebUrl] = useState(settings.webUrl ?? '')
  const [webKey, setWebKey] = useState('')
  const [orEngine, setOrEngine] = useState(settings.openRouterEngine || 'parallel')
  const [orMode, setOrMode] = useState(settings.openRouterMode || 'fast')
  const [webPassword, setWebPassword] = useState('')
  const [savingWeb, setSavingWeb] = useState(false)
  const [webError, setWebError] = useState('')
  const [webTest, setWebTest] = useState<TestState>()

  // Papers draft fields
  const [papersKeysOpen, setPapersKeysOpen] = useState(false)
  const [openAlexKey, setOpenAlexKey] = useState('')
  const [s2Key, setS2Key] = useState('')
  const [papersPassword, setPapersPassword] = useState('')
  const [savingPapers, setSavingPapers] = useState(false)
  const [papersError, setPapersError] = useState('')
  const [papersTest, setPapersTest] = useState<TestState>()

  // Vault semantic search state
  const [savingSemantic, setSavingSemantic] = useState(false)
  const [semanticError, setSemanticError] = useState('')

  const applyResponse = useStableCallback(
    (res: { settings: SearchSettingsView; index: SearchIndexStatus; config?: AIConfig }) => {
      setSettings(res.settings)
      setIndex(res.index)
      setWebBackend(res.settings.webBackend)
      setWebUrl(res.settings.webUrl ?? '')
      setOrEngine(res.settings.openRouterEngine || 'parallel')
      setOrMode(res.settings.openRouterMode || 'fast')
      if (res.config) onSave(res.config)
    },
  )

  useEffect(() => {
    const controller = new AbortController()
    getSearchStatus(controller.signal).then(
      (res) => {
        if (!controller.signal.aborted) applyResponse(res)
      },
      (failure) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(failure))
      },
    )
    return () => controller.abort()
  }, [applyResponse])

  // Poll index status gently only while semantic or PDF indexing is actively running.
  const isIndexing = index?.state === 'indexing' || (index?.offline.pdfPending ?? 0) > 0
  useEffect(() => {
    if (!isIndexing) return
    const timer = setInterval(() => {
      getSearchStatus()
        .then((res) => setIndex(res.index))
        .catch(() => {})
    }, 1500)
    return () => clearInterval(timer)
  }, [isIndexing])

  const providerNames = new Map((config.providers ?? []).map((p) => [p.id, p.name]))
  // Providers with an explicit /embeddings/models catalog (e.g. OpenRouter) tag those models
  // with embedding=true; for providers without a separate embedding list (OpenAI, Ollama,
  // llama-server), any listed model may be selected.
  const modelsList = catalog.models ?? []
  const explicitEmbedProviders = new Set(modelsList.filter((m) => m.embedding).map((m) => m.providerId ?? ''))
  const embedOptions: { value: string; label: string }[] = [
    { value: '', label: 'Off (offline lexical only)' },
  ]
  const seenModels = new Set<string>()
  for (const m of modelsList) {
    const pid = m.providerId ?? ''
    if (explicitEmbedProviders.has(pid) && !m.embedding) continue
    if (seenModels.has(m.id)) continue
    seenModels.add(m.id)
    embedOptions.push({ value: m.id, label: labelForModel(m.id, providerNames) })
  }
  const currentSemantic = settings.semanticModel ?? ''
  if (currentSemantic && !seenModels.has(currentSemantic)) {
    embedOptions.push({ value: currentSemantic, label: labelForModel(currentSemantic, providerNames) })
  }

  const webLocked = !!settings.webFromEnv
  const webNeedsKey = backendNeedsKey(webBackend)
  const webNeedsUrl = webBackend === 'searxng'
  const webIsOR = webBackend === 'openrouter'
  const hasSavedKeyForBackend = settings.webHasKey && settings.webBackend === webBackend
  const webNeedsPassword =
    (webNeedsKey && webKey.trim() !== '') ||
    (webNeedsUrl && (webUrl.trim() !== (settings.webUrl ?? '') || webBackend !== settings.webBackend))

  async function saveWeb(e?: FormEvent) {
    e?.preventDefault()
    setSavingWeb(true)
    setWebError('')
    try {
      const res = await saveSearchSettings({
        webBackend,
        webUrl: webNeedsUrl ? webUrl.trim() : undefined,
        webKey: webNeedsKey ? webKey.trim() : undefined,
        openRouterEngine: webIsOR ? orEngine : undefined,
        openRouterMode: webIsOR ? orMode : undefined,
        password: webNeedsPassword ? webPassword : undefined,
      })
      applyResponse(res)
      setWebKey('')
      setWebPassword('')
      notify('Saved web search settings')
    } catch (failure) {
      setWebError(errorMessage(failure))
    } finally {
      setSavingWeb(false)
    }
  }

  async function switchWebBackend(next: SearchBackendKind) {
    setWebBackend(next)
    setWebError('')
    setWebTest(undefined)
    // Backends without credentials/URL save immediately when picked.
    if (next === 'off' || next === 'auto') {
      setSavingWeb(true)
      try {
        const res = await saveSearchSettings({ webBackend: next })
        applyResponse(res)
      } catch (failure) {
        setWebError(errorMessage(failure))
      } finally {
        setSavingWeb(false)
      }
    }
  }

  async function runWebTest() {
    setWebTest({ status: 'testing' })
    setWebError('')
    try {
      const res = await testSearch({
        kind: 'web',
        webBackend,
        webUrl: webNeedsUrl ? webUrl.trim() : undefined,
        webKey: webNeedsKey && webKey.trim() ? webKey.trim() : undefined,
        openRouterEngine: webIsOR ? orEngine : undefined,
        openRouterMode: webIsOR ? orMode : undefined,
        password: webNeedsPassword ? webPassword : undefined,
      })
      setWebTest(formatSearchTest(res))
    } catch (failure) {
      setWebTest({ status: 'error', text: errorMessage(failure) })
    }
  }

  async function togglePapers(enabled: boolean) {
    setPapersError('')
    setSavingPapers(true)
    try {
      const res = await saveSearchSettings({ papersEnabled: enabled })
      applyResponse(res)
    } catch (failure) {
      setPapersError(errorMessage(failure))
    } finally {
      setSavingPapers(false)
    }
  }

  async function savePaperKeys(e: FormEvent) {
    e.preventDefault()
    setSavingPapers(true)
    setPapersError('')
    try {
      const res = await saveSearchSettings({
        openAlexKey: openAlexKey.trim() || undefined,
        semanticScholarKey: s2Key.trim() || undefined,
        password: papersPassword || undefined,
      })
      applyResponse(res)
      setOpenAlexKey('')
      setS2Key('')
      setPapersPassword('')
      notify('Saved paper search keys')
    } catch (failure) {
      setPapersError(errorMessage(failure))
    } finally {
      setSavingPapers(false)
    }
  }

  async function runPapersTest() {
    setPapersTest({ status: 'testing' })
    setPapersError('')
    try {
      const res = await testSearch({
        kind: 'papers',
        openAlexKey: openAlexKey.trim() || undefined,
        semanticScholarKey: s2Key.trim() || undefined,
      })
      setPapersTest(formatSearchTest(res))
    } catch (failure) {
      setPapersTest({ status: 'error', text: errorMessage(failure) })
    }
  }

  async function changeSemanticModel(model: string) {
    setSavingSemantic(true)
    setSemanticError('')
    try {
      const res = await saveSearchSettings({ semanticModel: model })
      applyResponse(res)
      notify(model ? 'Semantic search model updated' : 'Semantic search turned off')
    } catch (failure) {
      setSemanticError(errorMessage(failure))
    } finally {
      setSavingSemantic(false)
    }
  }

  async function triggerReindex(force: boolean) {
    setSemanticError('')
    try {
      setIndex(await reindexSearch(force))
    } catch (failure) {
      setSemanticError(errorMessage(failure))
    }
  }

  async function stopReindex() {
    setSemanticError('')
    try {
      setIndex(await cancelSearchReindex())
    } catch (failure) {
      setSemanticError(errorMessage(failure))
    }
  }

  async function dropCachedModel(model: string) {
    setSemanticError('')
    try {
      setIndex(await clearSearchIndex(model))
      notify('Cleared cached embeddings')
    } catch (failure) {
      setSemanticError(errorMessage(failure))
    }
  }

  const totalFiles = index?.totalFiles ?? 0
  const indexedFiles = index?.indexedFiles ?? 0
  const pct = totalFiles > 0 ? Math.min(100, Math.round((indexedFiles / totalFiles) * 100)) : 0
  const localHostsHint = config.localHosts?.length
    ? `Allowed local hosts: ${config.localHosts.join(', ')}.`
    : 'Public HTTPS endpoint, or add a local address to LOCAL_HOSTS on the server.'

  return (
    <div className="conn-page">
      {loadError && (
        <div role="alert" className="conn-notice is-danger">
          {loadError}
        </div>
      )}

      {/* Section 1: Web search */}
      <div className="settings-part" data-setting-id="search-web">
        <div className="settings-caption">Web search</div>
        <div className="settings-item">
          <div className="search-inline-row">
            <span id={webLabel}>Web search provider</span>
            {webLocked ? (
              <span className="conn-tag">From server · {settings.webEnvLabel}</span>
            ) : (
              <Select
                aria-labelledby={webLabel}
                value={webBackend}
                options={WEB_BACKENDS}
                disabled={!config.canManage || savingWeb}
                onChange={(v) => void switchWebBackend(v)}
              />
            )}
          </div>
          <small>
            {settings.webKillSwitch
              ? 'Disabled on the server via AI_SEARCH_URL=off.'
              : webLocked
                ? 'Configured in the server environment. Remove AI_SEARCH_URL / AI_SEARCH_API_KEY there to manage in Settings.'
                : webBackend === 'off'
                  ? 'Web search is turned off. The assistant can still read URLs you share.'
                  : webBackend === 'auto'
                    ? 'Uses native search on your active AI provider (OpenRouter, OpenAI, Gemini, or Anthropic) when supported.'
                    : webBackend === 'searxng'
                      ? `Self-hosted SearXNG JSON endpoint. ${localHostsHint}`
                      : webBackend === 'openrouter'
                        ? 'Uses your configured OpenRouter provider with custom search engine and speed.'
                        : `Uses ${WEB_BACKENDS.find((b) => b.value === webBackend)?.label} for assistant and MCP web_search.`}
          </small>
        </div>

        {!webLocked && (webNeedsKey || webNeedsUrl || webIsOR) && config.canManage && (
          <form className="search-subfields" onSubmit={(e) => void saveWeb(e)}>
            {webNeedsKey && (
              <label className="conn-field">
                API key {hasSavedKeyForBackend ? '(leave blank to keep)' : ''}
                <input
                  type="password"
                  aria-label="Web search API key"
                  autoComplete="new-password"
                  placeholder={hasSavedKeyForBackend ? '•••••••• (saved)' : 'Enter API key'}
                  value={webKey}
                  onChange={(e) => {
                    setWebKey(e.target.value)
                    setWebTest(undefined)
                  }}
                  required={!hasSavedKeyForBackend}
                />
              </label>
            )}
            {webNeedsUrl && (
              <label className="conn-field">
                SearXNG endpoint URL
                <input
                  type="url"
                  aria-label="SearXNG endpoint URL"
                  placeholder="https://search.example.com/search"
                  value={webUrl}
                  onChange={(e) => {
                    setWebUrl(e.target.value)
                    setWebTest(undefined)
                  }}
                  required
                />
              </label>
            )}
            {webIsOR && (
              <div className="conn-grid">
                <label className="conn-field">
                  <span id={orEngineLabel}>Engine</span>
                  <Select
                    aria-labelledby={orEngineLabel}
                    value={orEngine}
                    options={OR_ENGINES}
                    onChange={setOrEngine}
                  />
                </label>
                <label className="conn-field">
                  <span id={orModeLabel}>Mode</span>
                  <Select
                    aria-labelledby={orModeLabel}
                    value={orMode}
                    options={OR_MODES}
                    onChange={setOrMode}
                  />
                </label>
              </div>
            )}
            {webNeedsPassword && (
              <label className="conn-field">
                Folio password
                <input
                  type="password"
                  aria-label="Folio password for web search"
                  autoComplete="current-password"
                  placeholder="Required to save key or address changes"
                  value={webPassword}
                  onChange={(e) => setWebPassword(e.target.value)}
                  required
                />
              </label>
            )}
            {webError && (
              <div role="alert" className="conn-notice is-danger">
                {webError}
              </div>
            )}
            <TestStatusLine state={webTest} />
            <ConnectionActions
              saving={savingWeb}
              saveLabel="Save"
              savingLabel="Saving…"
              onCancel={() => {
                setWebBackend(settings.webBackend)
                setWebUrl(settings.webUrl ?? '')
                setWebKey('')
                setWebPassword('')
                setWebError('')
                setWebTest(undefined)
              }}
              testing={webTest?.status === 'testing'}
              onTest={() => void runWebTest()}
            />
          </form>
        )}

        {((!webLocked && webBackend === 'auto') || (webLocked && !settings.webKillSwitch)) &&
          config.canManage && (
            <div className="search-actions-row">
              <button
                type="button"
                className="secondary"
                disabled={webTest?.status === 'testing'}
                onClick={() => void runWebTest()}
              >
                Test search
              </button>
              <TestStatusLine state={webTest} />
            </div>
          )}
      </div>

      {/* Section 2: Academic papers */}
      <div className="settings-part" data-setting-id="search-papers">
        <div className="settings-caption">Academic papers</div>
        <div className="settings-item">
          <label>
            Search scientific papers
            <input
              type="checkbox"
              role="switch"
              checked={settings.papersEnabled}
              disabled={!config.canManage || settings.webKillSwitch || savingPapers}
              onChange={(e) => void togglePapers(e.target.checked)}
            />
          </label>
          <small>
            Uses OpenAlex, Crossref, PubMed, and arXiv (HTML-first with automatic PDF fallback). Works without
            keys.
          </small>
        </div>

        {settings.papersEnabled && config.canManage && (
          <div className="settings-item">
            <div className="search-inline-row">
              <small>
                Optional API keys
                {settings.papersOpenAlexEnv || settings.papersOpenAlexKey ? ' · OpenAlex set' : ''}
                {settings.papersS2Key ? ' · Semantic Scholar set' : ''}
              </small>
              <button type="button" className="search-link-btn" onClick={() => setPapersKeysOpen((v) => !v)}>
                {papersKeysOpen ? 'Hide' : 'Configure'}
              </button>
            </div>
            {papersKeysOpen && (
              <form className="search-subfields" onSubmit={(e) => void savePaperKeys(e)}>
                <div className="conn-grid">
                  <label className="conn-field">
                    OpenAlex API key {settings.papersOpenAlexEnv ? '(from server)' : '(optional)'}
                    <input
                      type="password"
                      aria-label="OpenAlex API key"
                      autoComplete="new-password"
                      disabled={settings.papersOpenAlexEnv}
                      placeholder={
                        settings.papersOpenAlexEnv
                          ? 'Set in server environment'
                          : settings.papersOpenAlexKey
                            ? '•••••••• (saved)'
                            : 'Raises limit ~100 → 1,000/day'
                      }
                      value={openAlexKey}
                      onChange={(e) => setOpenAlexKey(e.target.value)}
                    />
                  </label>
                  <label className="conn-field">
                    Semantic Scholar key (optional)
                    <input
                      type="password"
                      aria-label="Semantic Scholar API key"
                      autoComplete="new-password"
                      placeholder={
                        settings.papersS2Key ? '•••••••• (saved)' : 'Adds TLDRs & fresher preprints'
                      }
                      value={s2Key}
                      onChange={(e) => setS2Key(e.target.value)}
                    />
                  </label>
                </div>
                {(openAlexKey.trim() !== '' || s2Key.trim() !== '') && (
                  <label className="conn-field">
                    Folio password
                    <input
                      type="password"
                      aria-label="Folio password for paper keys"
                      autoComplete="current-password"
                      placeholder="Required to save API keys"
                      value={papersPassword}
                      onChange={(e) => setPapersPassword(e.target.value)}
                      required
                    />
                  </label>
                )}
                {papersError && (
                  <div role="alert" className="conn-notice is-danger">
                    {papersError}
                  </div>
                )}
                <TestStatusLine state={papersTest} />
                <ConnectionActions
                  saving={savingPapers}
                  saveLabel="Save keys"
                  savingLabel="Saving…"
                  onCancel={() => {
                    setOpenAlexKey('')
                    setS2Key('')
                    setPapersPassword('')
                    setPapersError('')
                    setPapersTest(undefined)
                    setPapersKeysOpen(false)
                  }}
                  testing={papersTest?.status === 'testing'}
                  onTest={() => void runPapersTest()}
                />
              </form>
            )}
          </div>
        )}
      </div>

      {/* Section 3: Vault search */}
      <div className="settings-part" data-setting-id="search-vault">
        <div className="settings-caption">Vault search</div>
        <div className="settings-item">
          <div className="search-inline-row">
            <span>Offline vault index</span>
            <span className="conn-tag">
              {index
                ? index.offline.pdfPending > 0
                  ? `Indexing ${index.offline.pdfPending} PDFs…`
                  : 'Notes + PDFs · Ready'
                : 'Loading…'}
            </span>
          </div>
          <small>
            {index
              ? `${index.offline.notes} ${index.offline.notes === 1 ? 'note' : 'notes'} and ${index.offline.pdfs} ${index.offline.pdfs === 1 ? 'PDF' : 'PDFs'} (${index.offline.pdfPages} ${index.offline.pdfPages === 1 ? 'page' : 'pages'}) indexed locally. Works 100% offline.`
              : 'Notes and PDFs are indexed locally for offline search.'}
          </small>
        </div>

        <div className="settings-item">
          <div className="search-inline-row">
            <span id={semanticLabel}>Semantic search model</span>
            <Select
              aria-labelledby={semanticLabel}
              value={currentSemantic}
              options={embedOptions}
              disabled={!config.canManage || savingSemantic}
              onChange={(v) => void changeSemanticModel(v)}
            />
          </div>
          <small>
            Independent of chat models. Works with any cloud or local OpenAI-compatible provider (e.g.
            OpenRouter, Ollama, or llama-server via LOCAL_HOSTS). Vectors live only in rebuildable server
            state.
          </small>

          {semanticError && (
            <div role="alert" className="conn-notice is-danger">
              {semanticError}
            </div>
          )}
          {index?.state === 'error' && index.error && (
            <div role="alert" className="conn-notice is-warn">
              {index.error}
            </div>
          )}

          {currentSemantic &&
            index &&
            (index.state === 'indexing' ? (
              <div className="search-progress-wrap">
                <div
                  className="search-progress-bar"
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="search-progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="search-progress-meta">
                  <span>
                    Indexing in background · {index.indexedFiles} / {index.totalFiles} files
                    {index.activeModel && index.activeModel !== index.desiredModel
                      ? ' · previous index stays active'
                      : ''}
                  </span>
                  <button
                    type="button"
                    className="search-link-btn is-danger"
                    onClick={() => void stopReindex()}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="search-progress-meta">
                <span>
                  {index.state === 'ready'
                    ? `Indexed · ${index.chunks ?? 0} chunks (${formatBytes(index.bytes ?? 0)})`
                    : 'Not indexed yet'}
                </span>
                <span>
                  <button type="button" className="search-link-btn" onClick={() => void triggerReindex(true)}>
                    Re-index
                  </button>
                </span>
              </div>
            ))}

          {index?.cachedModels && index.cachedModels.length > 0 && (
            <div className="search-cache-list">
              {index.cachedModels.map((cm) => (
                <div key={cm.model} className="search-cache-row">
                  <span className="search-cache-name" title={cm.model}>
                    {labelForModel(cm.model, providerNames)} · {cm.chunks} chunks ({formatBytes(cm.bytes)})
                  </span>
                  <button
                    type="button"
                    className="search-link-btn is-danger"
                    onClick={() => void dropCachedModel(cm.model)}
                  >
                    Clear
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <small className="conn-note">
        {secretsNote('Search API keys', config.secretsProtected)} Switching chat models never re-indexes your
        vault.
      </small>
    </div>
  )
}
