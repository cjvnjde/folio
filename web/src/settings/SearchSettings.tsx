import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import {
  cancelSearchReindex,
  clearSearchIndex,
  estimateSearchIndex,
  getSearchStatus,
  reindexSearch,
  saveSearchSettings,
  testSearch,
  type AIConfig,
  type AvailableModel,
  type SearchBackendKind,
  type SearchIndexEstimate,
  type SearchIndexStatus,
  type SearchSettingsView,
} from '../api'
import { errorMessage } from '../lib/errors'
import { providerNameOf, splitModelRef } from '../lib/modelName'
import { money } from '../lib/money'
import { fileSize } from '../lib/text'
import type { Session } from '../session/session'
import { Confirm } from '../ui/Confirm'
import { PasswordInput } from '../ui/PasswordInput'
import { Select } from '../ui/Select'
import { notify } from '../ui/Toasts'
import { useStableCallback } from '../ui/useStableCallback'
import {
  ConnectionActions,
  formatTestResult,
  handleFormEscape,
  RemoveKey,
  TestStatusLine,
  type TestState,
} from './connections'
import { webSearches } from './choices'
import { ModelName } from './ModelName'
import { ModelPicker } from './ModelPicker'
import { useCatalog } from './useCatalog'
import './connections.css'
import './search-settings.css'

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

const fitsEmbedding = (model: AvailableModel) => !!model.embedding

const tokens = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const files = new Intl.NumberFormat('en')

/** What the owner decides before a provider gets the text of the whole vault. */
interface Question {
  provider: string
  again: boolean
  estimate: SearchIndexEstimate
  start: () => Promise<void>
}

function IndexQuestion({ provider, again, estimate, start, close }: Question & { close: () => void }) {
  const count = `${files.format(estimate.files)} ${estimate.files === 1 ? 'file' : 'files'}`
  const { cost } = estimate
  return (
    <Confirm title={`Index ${count}${again ? ' again' : ''}?`} action="Index" confirm={start} close={close}>
      About {tokens.format(estimate.tokens)} tokens go to {provider}
      {cost === undefined ? '. Folio doesn’t know the price.' : `, for ${money({ cost })}.`}{' '}
      {again
        ? 'The index you have stays in use until the new one is ready.'
        : 'Later, only changes are sent.'}
    </Confirm>
  )
}

const inChunks = (count: number) => `${count} ${count === 1 ? 'chunk' : 'chunks'}`

function Failed({ error }: { error: string }) {
  if (!error) return
  return (
    <div role="alert" className="conn-notice is-danger">
      {error}
    </div>
  )
}

interface Props {
  session: Session
  onSave: (config: AIConfig) => void
}

/** Stacked sections for Web search, Academic papers, and Vault search. */
export function SearchSettings({ session, onSave }: Props) {
  const config = session.ai
  const catalog = useCatalog(session, onSave)
  const webLabel = useId()
  const orEngineLabel = useId()
  const orModeLabel = useId()
  const semanticLabel = useId()
  const openAlexField = useId()
  const s2Field = useId()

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
  const webTestSeq = useRef(0)
  const webDraftDirty = useRef(false)
  const webRow = useRef<HTMLDivElement>(null)

  // Papers draft fields
  const [papersKeysOpen, setPapersKeysOpen] = useState(false)
  const [openAlexKey, setOpenAlexKey] = useState('')
  const [s2Key, setS2Key] = useState('')
  const [papersPassword, setPapersPassword] = useState('')
  const [savingPapers, setSavingPapers] = useState(false)
  const [papersError, setPapersError] = useState('')
  const [papersTest, setPapersTest] = useState<TestState>()
  const papersTestSeq = useRef(0)
  const papersOpener = useRef<HTMLButtonElement>(null)

  // Vault semantic search state
  const [savingSemantic, setSavingSemantic] = useState(false)
  const [semanticError, setSemanticError] = useState('')
  const [question, setQuestion] = useState<Question>()
  const [clearing, setClearing] = useState<{ model: string; drop: () => Promise<void> }>()

  function clearWebTest() {
    webTestSeq.current++
    setWebTest(undefined)
  }

  function clearPapersTest() {
    papersTestSeq.current++
    setPapersTest(undefined)
  }

  const applyResponse = useStableCallback(
    (
      res: { settings: SearchSettingsView; index: SearchIndexStatus; config?: AIConfig },
      syncWebDraft = false,
    ) => {
      setSettings(res.settings)
      setIndex(res.index)
      if (syncWebDraft) {
        webDraftDirty.current = false
        setWebBackend(res.settings.webBackend)
        setWebUrl(res.settings.webUrl ?? '')
        setOrEngine(res.settings.openRouterEngine || 'parallel')
        setOrMode(res.settings.openRouterMode || 'fast')
      }
      if (res.config) onSave(res.config)
    },
  )

  useEffect(() => {
    const controller = new AbortController()
    getSearchStatus(controller.signal).then(
      (res) => {
        if (!controller.signal.aborted) applyResponse(res, !webDraftDirty.current)
      },
      (failure) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(failure))
      },
    )
    return () => controller.abort()
  }, [applyResponse])

  // Poll index status gently only while semantic or offline document indexing is actively running,
  // and now and then after an error, because the server tries again by itself.
  const pendingOffline = (index?.offline.pdfPending ?? 0) + (index?.offline.docsPending ?? 0)
  const isIndexing = index?.state === 'indexing' || pendingOffline > 0
  const pollEvery = isIndexing ? 1500 : index?.state === 'error' ? 15_000 : 0
  useEffect(() => {
    if (!pollEvery) return
    const timer = setInterval(() => {
      getSearchStatus()
        .then((res) => setIndex(res.index))
        .catch(() => {})
    }, pollEvery)
    return () => clearInterval(timer)
  }, [pollEvery])

  const currentSemantic = settings.semanticModel ?? ''
  const offlineDocs = index?.offline.docs ?? 0
  const offlineSummary = !index
    ? ''
    : index.offline.pdfPending > 0 && (index.offline.docsPending ?? 0) === 0
      ? `Indexing ${index.offline.pdfPending} ${index.offline.pdfPending === 1 ? 'PDF' : 'PDFs'}…`
      : pendingOffline > 0
        ? `Indexing ${pendingOffline} ${pendingOffline === 1 ? 'document' : 'documents'}…`
        : [
            `${index.offline.notes} ${index.offline.notes === 1 ? 'note' : 'notes'}`,
            index.offline.pdfs > 0
              ? `${index.offline.pdfs} ${index.offline.pdfs === 1 ? 'PDF' : 'PDFs'}`
              : '',
            offlineDocs > 0 ? `${offlineDocs} ${offlineDocs === 1 ? 'doc' : 'docs'}` : '',
          ]
            .filter(Boolean)
            .join(' · ') + ' indexed'
  const otherCached = (index?.cachedModels ?? []).filter((cm) => cm.model !== currentSemantic)
  const cached = index?.cachedModels?.find((cm) => cm.model === currentSemantic)
  const isReady = index?.state === 'ready'
  const activeCached = isReady || !!cached
  // An index that is not complete goes on where it stopped. Only a complete one starts over.
  const indexAction = isReady
    ? 'Re-index'
    : index?.state === 'error'
      ? 'Try again'
      : cached
        ? 'Continue'
        : 'Index now'
  const isPaused = index?.state === 'paused' && !!cached

  const webLocked = !!settings.webFromEnv
  const webNeedsKey = backendNeedsKey(webBackend)
  const webNeedsUrl = webBackend === 'searxng'
  const webIsOR = webBackend === 'openrouter'
  const isSavedBackend = settings.webBackend === webBackend
  const hasSavedKeyForBackend = settings.webHasKey && !settings.webIssue && isSavedBackend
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
      applyResponse(res, true)
      setWebKey('')
      setWebPassword('')
      clearWebTest()
      notify('Saved web search settings')
    } catch (failure) {
      setWebError(errorMessage(failure))
    } finally {
      setSavingWeb(false)
    }
  }

  function discardWeb() {
    webDraftDirty.current = false
    setWebBackend(settings.webBackend)
    setWebUrl(settings.webUrl ?? '')
    setOrEngine(settings.openRouterEngine || 'parallel')
    setOrMode(settings.openRouterMode || 'fast')
    setWebKey('')
    setWebPassword('')
    setWebError('')
    clearWebTest()
  }

  // The form can be gone then, and the focus with it.
  function cancelWeb() {
    discardWeb()
    webRow.current?.querySelector('button')?.focus()
  }

  function cancelPapers() {
    setOpenAlexKey('')
    setS2Key('')
    setPapersPassword('')
    setPapersError('')
    clearPapersTest()
    setPapersKeysOpen(false)
    papersOpener.current?.focus()
  }

  async function switchWebBackend(next: SearchBackendKind) {
    webDraftDirty.current = true
    setWebBackend(next)
    // A key is for one service only.
    setWebKey('')
    setWebPassword('')
    setWebError('')
    clearWebTest()
    // Backends without credentials/URL save immediately when picked.
    if (next === 'off' || next === 'auto') {
      setSavingWeb(true)
      try {
        const res = await saveSearchSettings({ webBackend: next })
        applyResponse(res, true)
      } catch (failure) {
        discardWeb()
        setWebError(errorMessage(failure))
      } finally {
        setSavingWeb(false)
      }
    }
  }

  async function runWebTest() {
    const seq = ++webTestSeq.current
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
      if (webTestSeq.current !== seq) return
      setWebTest(formatTestResult(res, 'result'))
    } catch (failure) {
      if (webTestSeq.current !== seq) return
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
      clearPapersTest()
      notify('Saved paper search keys')
    } catch (failure) {
      setPapersError(errorMessage(failure))
    } finally {
      setSavingPapers(false)
    }
  }

  async function removePaperKey(key: 'clearOpenAlexKey' | 'clearS2Key') {
    setPapersError('')
    try {
      applyResponse(await saveSearchSettings({ [key]: true }))
      clearPapersTest()
      notify('Removed the key')
    } catch (failure) {
      setPapersError(errorMessage(failure))
    }
  }

  async function runPapersTest() {
    const seq = ++papersTestSeq.current
    setPapersTest({ status: 'testing' })
    setPapersError('')
    try {
      const res = await testSearch({
        kind: 'papers',
        openAlexKey: openAlexKey.trim() || undefined,
        semanticScholarKey: s2Key.trim() || undefined,
      })
      if (papersTestSeq.current !== seq) return
      setPapersTest(formatTestResult(res, 'result'))
    } catch (failure) {
      if (papersTestSeq.current !== seq) return
      setPapersTest({ status: 'error', text: errorMessage(failure) })
    }
  }

  /** Starts indexing. If that costs something, the owner sees how much and decides. */
  async function askFirst(model: string, again: boolean, start: () => Promise<void>) {
    setSavingSemantic(true)
    setSemanticError('')
    try {
      const estimate = await estimateSearchIndex(model, again)
      if (estimate.files && !estimate.local && estimate.cost !== 0)
        setQuestion({
          provider: providerNameOf(splitModelRef(model).providerId, config.providers) || 'the provider',
          again,
          estimate,
          start,
        })
      else await start()
    } catch (failure) {
      setSemanticError(errorMessage(failure))
    } finally {
      setSavingSemantic(false)
    }
  }

  async function changeSemanticModel(model: string) {
    const change = async () => {
      applyResponse(await saveSearchSettings({ semanticModel: model }))
      notify(model ? 'Semantic search model updated' : 'Semantic search turned off')
    }
    if (model) return askFirst(model, false, change)
    setSavingSemantic(true)
    setSemanticError('')
    try {
      await change()
    } catch (failure) {
      setSemanticError(errorMessage(failure))
    } finally {
      setSavingSemantic(false)
    }
  }

  async function triggerReindex(force: boolean) {
    const start = async () => setIndex(await reindexSearch(force))
    // Going on with an index was agreed to when it began.
    if (force || !cached) return askFirst(currentSemantic, force, start)
    setSemanticError('')
    try {
      await start()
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

  const providerOf = (model: string) =>
    config.providers?.find((p) => p.id === splitModelRef(model).providerId)

  async function dropCachedModel(model: string) {
    const drop = async () => {
      setIndex(await clearSearchIndex(model))
      notify('Cleared cached embeddings')
    }
    if (!providerOf(model)?.local) return setClearing({ model, drop })
    setSemanticError('')
    try {
      await drop()
    } catch (failure) {
      setSemanticError(errorMessage(failure))
    }
  }

  // An error is in the form it belongs to, and otherwise below the control that failed.
  const webForm = !webLocked && (webNeedsKey || webNeedsUrl || webIsOR) && config.canManage
  const papersKeyTyped = openAlexKey.trim() !== '' || s2Key.trim() !== ''
  const papersForm = settings.papersEnabled && config.canManage && papersKeysOpen
  const totalFiles = index?.totalFiles ?? 0
  const indexedFiles = index?.indexedFiles ?? 0
  const pct = totalFiles > 0 ? Math.min(100, Math.round((indexedFiles / totalFiles) * 100)) : 0
  const localHostsHint = config.localHosts?.length
    ? `Allowed local hosts: ${config.localHosts.join(', ')}.`
    : 'Public HTTPS endpoint, or add a local address to LOCAL_HOSTS on the server.'

  return (
    <div className="conn-page">
      <Failed error={loadError} />

      {/* Section 1: Web search */}
      <div className="settings-part" data-setting-id="search-web">
        <div className="settings-caption">Web search</div>
        <div className="settings-item">
          <div className="search-inline-row" ref={webRow}>
            <span id={webLabel}>Web search provider</span>
            {webLocked ? (
              <span className="conn-tag">From server · {settings.webEnvLabel}</span>
            ) : (
              <Select
                aria-labelledby={webLabel}
                value={webBackend}
                options={webSearches}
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
                        : `Uses ${webSearches.find((b) => b.value === webBackend)?.label} for assistant and MCP web_search.`}
          </small>
        </div>

        {webForm ? (
          <form
            className="search-subfields"
            onSubmit={(e) => void saveWeb(e)}
            // With nothing to discard, Escape leaves the page as everywhere else.
            onKeyDown={(e) => webDraftDirty.current && handleFormEscape(e, cancelWeb)}
          >
            {settings.webIssue && isSavedBackend && (
              <div className="conn-notice is-warn">{settings.webIssue}</div>
            )}
            {webNeedsKey && (
              <label className="conn-field">
                API key {hasSavedKeyForBackend ? '(leave blank to keep)' : ''}
                <PasswordInput
                  aria-label="Web search API key"
                  toggleLabel="API key"
                  autoComplete="new-password"
                  placeholder={hasSavedKeyForBackend ? '•••••••• (saved)' : 'Enter API key'}
                  value={webKey}
                  onChange={(e) => {
                    webDraftDirty.current = true
                    setWebKey(e.target.value)
                    clearWebTest()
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
                    webDraftDirty.current = true
                    setWebUrl(e.target.value)
                    clearWebTest()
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
                    onChange={(v) => {
                      webDraftDirty.current = true
                      setOrEngine(v)
                      clearWebTest()
                    }}
                  />
                </label>
                <label className="conn-field">
                  <span id={orModeLabel}>Mode</span>
                  <Select
                    aria-labelledby={orModeLabel}
                    value={orMode}
                    options={OR_MODES}
                    onChange={(v) => {
                      webDraftDirty.current = true
                      setOrMode(v)
                      clearWebTest()
                    }}
                  />
                </label>
              </div>
            )}
            {webNeedsPassword && (
              <label className="conn-field">
                Folio password
                <PasswordInput
                  aria-label="Folio password for web search"
                  toggleLabel="Folio password"
                  autoComplete="current-password"
                  placeholder="Required to save key or address changes"
                  value={webPassword}
                  onChange={(e) => {
                    setWebPassword(e.target.value)
                    clearWebTest()
                  }}
                  required
                />
              </label>
            )}
            <Failed error={webError} />
            <TestStatusLine state={webTest} />
            <ConnectionActions
              saving={savingWeb}
              saveLabel="Save"
              savingLabel="Saving…"
              onCancel={cancelWeb}
              testing={webTest?.status === 'testing'}
              onTest={() => void runWebTest()}
            />
          </form>
        ) : (
          <Failed error={webError} />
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

        {!papersForm && <Failed error={papersError} />}

        {settings.papersEnabled && config.canManage && (
          <div className="settings-item">
            {settings.papersIssue && <div className="conn-notice is-warn">{settings.papersIssue}</div>}
            <div className="search-inline-row">
              <small>
                Optional API keys
                {settings.papersOpenAlexEnv || settings.papersOpenAlexKey ? ' · OpenAlex set' : ''}
                {settings.papersS2Key ? ' · Semantic Scholar set' : ''}
              </small>
              <button
                ref={papersOpener}
                type="button"
                className="conn-link"
                onClick={() => setPapersKeysOpen((v) => !v)}
              >
                {papersKeysOpen ? 'Hide' : 'Configure'}
              </button>
            </div>
            {papersForm && (
              <form
                className="search-subfields"
                onSubmit={(e) => void savePaperKeys(e)}
                onKeyDown={(e) => handleFormEscape(e, cancelPapers)}
              >
                <div className="conn-grid">
                  <div className="conn-field">
                    <span className="conn-field-head">
                      <label htmlFor={openAlexField}>
                        OpenAlex API key {settings.papersOpenAlexEnv ? '(from server)' : '(optional)'}
                      </label>
                      {settings.papersOpenAlexKey && !settings.papersOpenAlexEnv && (
                        <RemoveKey of="OpenAlex API key" remove={() => removePaperKey('clearOpenAlexKey')} />
                      )}
                    </span>
                    <PasswordInput
                      id={openAlexField}
                      aria-label="OpenAlex API key"
                      toggleLabel="OpenAlex API key"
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
                      onChange={(e) => {
                        setOpenAlexKey(e.target.value)
                        clearPapersTest()
                      }}
                    />
                  </div>
                  <div className="conn-field">
                    <span className="conn-field-head">
                      <label htmlFor={s2Field}>Semantic Scholar key (optional)</label>
                      {settings.papersS2Key && (
                        <RemoveKey of="Semantic Scholar key" remove={() => removePaperKey('clearS2Key')} />
                      )}
                    </span>
                    <PasswordInput
                      id={s2Field}
                      aria-label="Semantic Scholar API key"
                      toggleLabel="Semantic Scholar API key"
                      autoComplete="new-password"
                      placeholder={
                        settings.papersS2Key ? '•••••••• (saved)' : 'Adds TLDRs & fresher preprints'
                      }
                      value={s2Key}
                      onChange={(e) => {
                        setS2Key(e.target.value)
                        clearPapersTest()
                      }}
                    />
                  </div>
                </div>
                {papersKeyTyped && (
                  <label className="conn-field">
                    Folio password
                    <PasswordInput
                      aria-label="Folio password for paper keys"
                      toggleLabel="Folio password"
                      autoComplete="current-password"
                      placeholder="Required to save API keys"
                      value={papersPassword}
                      onChange={(e) => setPapersPassword(e.target.value)}
                      required
                    />
                  </label>
                )}
                <Failed error={papersError} />
                <TestStatusLine state={papersTest} />
                <ConnectionActions
                  saving={savingPapers}
                  saveDisabled={!papersKeyTyped}
                  saveLabel="Save keys"
                  savingLabel="Saving…"
                  onCancel={cancelPapers}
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
        <div className="search-caption-row">
          <div className="settings-caption">Vault search</div>
          {offlineSummary && <span className="search-caption-meta">{offlineSummary}</span>}
        </div>

        <div className="settings-item">
          <div className="search-inline-row">
            <span id={semanticLabel}>Semantic search</span>
            <div className="search-model-wrap">
              <ModelPicker
                label="Semantic search model"
                aria-labelledby={semanticLabel}
                fits={fitsEmbedding}
                value={currentSemantic}
                placeholder="Off"
                offLabel="Off (keyword search only)"
                disabled={!config.canManage || savingSemantic}
                endpoint={config.endpoint}
                providers={config.providers}
                catalog={catalog}
                onSelect={(model) => void changeSemanticModel(model)}
              />
              {currentSemantic && config.canManage && (
                <button
                  type="button"
                  className="icon"
                  disabled={savingSemantic}
                  aria-label="Turn off semantic search"
                  title="Turn off"
                  onClick={() => void changeSemanticModel('')}
                >
                  <X />
                </button>
              )}
            </div>
          </div>
          <small>Optional. Finds notes by meaning alongside keyword search.</small>
          {question && <IndexQuestion {...question} close={() => setQuestion(undefined)} />}
          {clearing && (
            <Confirm
              title="Clear this index?"
              action="Clear"
              destructive
              confirm={clearing.drop}
              close={() => setClearing(undefined)}
            >
              To find notes by meaning with {splitModelRef(clearing.model).model} again, all of them have to
              be sent and paid again.
            </Confirm>
          )}

          <Failed error={semanticError} />
          {index?.state === 'error' && index.error && (
            <div role="alert" className="conn-notice is-warn">
              {index.error}
            </div>
          )}

          {index?.queryError && (
            <div role="alert" className="conn-notice is-warn">
              The last search by meaning failed. {index.queryError}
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
                    {index.batchMode ? 'Batch indexing (50% off)' : 'Indexing'}
                    {totalFiles > 0 ? ` · ${indexedFiles} / ${totalFiles} files` : '…'}
                    {index.activeModel && index.activeModel !== index.desiredModel
                      ? ' · previous index active'
                      : ''}
                  </span>
                  <button type="button" className="conn-link is-danger" onClick={() => void stopReindex()}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="search-progress-meta">
                <span>
                  {isPaused ? 'Paused · ' : ''}
                  {isReady
                    ? `${inChunks(index.chunks ?? 0)} · ${fileSize(index.bytes ?? 0)}`
                    : cached
                      ? `${inChunks(cached.chunks)} · ${fileSize(cached.bytes)}`
                      : 'Not indexed yet'}
                  {index.partialFiles ? (
                    <span title="The model refused some of their text, for example because it is too long.">
                      {` · ${index.partialFiles} ${index.partialFiles === 1 ? 'file' : 'files'} incomplete`}
                    </span>
                  ) : null}
                </span>
                <span className="search-status-actions">
                  <button
                    type="button"
                    className="conn-link"
                    disabled={savingSemantic}
                    onClick={() => void triggerReindex(isReady)}
                  >
                    {indexAction}
                  </button>
                  {activeCached && (
                    <button
                      type="button"
                      className="conn-link is-danger"
                      onClick={() => void dropCachedModel(currentSemantic)}
                    >
                      Clear
                    </button>
                  )}
                </span>
              </div>
            ))}

          {otherCached.length > 0 && (
            <div className="search-cache-list">
              {otherCached.map((cm) => (
                <div key={cm.model} className="search-cache-row">
                  <span className="search-cache-name">
                    <ModelName id={cm.model} providers={config.providers} />
                    <span>
                      · {inChunks(cm.chunks)} ({fileSize(cm.bytes)})
                    </span>
                  </span>
                  <button
                    type="button"
                    className="conn-link is-danger"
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
    </div>
  )
}
