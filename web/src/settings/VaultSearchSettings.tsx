import { useEffect, useId, useState } from 'react'
import { X } from 'lucide-react'
import {
  cancelSearchReindex,
  clearSearchIndex,
  estimateSearchIndex,
  getSearchStatus,
  reindexSearch,
  saveSearchSettings,
  type AvailableModel,
  type SearchIndexEstimate,
  type SearchIndexStatus,
} from '../api'
import { errorMessage } from '../lib/errors'
import { providerNameOf, splitModelRef } from '../lib/modelName'
import { money } from '../lib/money'
import { fileSize } from '../lib/text'
import { Confirm } from '../ui/Confirm'
import { notify } from '../ui/Toasts'
import { Failed } from './connections'
import { ModelName } from './ModelName'
import { ModelPicker } from './ModelPicker'
import type { SearchPart } from './SearchSettings'
import type { useCatalog } from './useCatalog'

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

/** The index of the notes and files, and the model that finds them by meaning. */
export function VaultSearchSettings({
  config,
  settings,
  apply,
  index,
  setIndex,
  catalog,
}: SearchPart & {
  index?: SearchIndexStatus
  setIndex: (index: SearchIndexStatus) => void
  catalog: ReturnType<typeof useCatalog>
}) {
  const label = useId()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [question, setQuestion] = useState<Question>()
  const [clearing, setClearing] = useState<{ model: string; clear: () => Promise<void> }>()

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
  }, [pollEvery, setIndex])

  const current = settings.semanticModel ?? ''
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
  const otherCached = (index?.cachedModels ?? []).filter((cm) => cm.model !== current)
  const cached = index?.cachedModels?.find((cm) => cm.model === current)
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

  /** Starts indexing. If that costs something, the owner sees how much and decides. */
  async function askFirst(model: string, again: boolean, start: () => Promise<void>) {
    setSaving(true)
    setError('')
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
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  async function changeModel(model: string) {
    const change = async () => {
      apply(await saveSearchSettings({ semanticModel: model }))
      notify(model ? 'Semantic search model updated' : 'Semantic search turned off')
    }
    if (model) return askFirst(model, false, change)
    setSaving(true)
    setError('')
    try {
      await change()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  async function reindex(force: boolean) {
    const start = async () => setIndex(await reindexSearch(force))
    // Going on with an index was agreed to when it began.
    if (force || !cached) return askFirst(current, force, start)
    setError('')
    try {
      await start()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  async function stop() {
    setError('')
    try {
      setIndex(await cancelSearchReindex())
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  const providerOf = (model: string) =>
    config.providers?.find((p) => p.id === splitModelRef(model).providerId)

  async function drop(model: string) {
    const clear = async () => {
      setIndex(await clearSearchIndex(model))
      notify('Cleared cached embeddings')
    }
    if (!providerOf(model)?.local) return setClearing({ model, clear })
    setError('')
    try {
      await clear()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  const totalFiles = index?.totalFiles ?? 0
  const indexedFiles = index?.indexedFiles ?? 0
  const pct = totalFiles > 0 ? Math.min(100, Math.round((indexedFiles / totalFiles) * 100)) : 0

  return (
    <div className="settings-part" data-setting-id="search-vault">
      <div className="search-caption-row">
        <div className="settings-caption">Vault search</div>
        {offlineSummary && <span className="search-caption-meta">{offlineSummary}</span>}
      </div>

      <div className="settings-item">
        <div className="search-inline-row">
          <span id={label}>Semantic search</span>
          <div className="search-model-wrap">
            <ModelPicker
              label="Semantic search model"
              aria-labelledby={label}
              fits={fitsEmbedding}
              value={current}
              placeholder="Off"
              offLabel="Off (keyword search only)"
              disabled={!config.canManage || saving}
              endpoint={config.endpoint}
              providers={config.providers}
              catalog={catalog}
              onSelect={(model) => void changeModel(model)}
            />
            {current && config.canManage && (
              <button
                type="button"
                className="icon"
                disabled={saving}
                aria-label="Turn off semantic search"
                title="Turn off"
                onClick={() => void changeModel('')}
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
            confirm={clearing.clear}
            close={() => setClearing(undefined)}
          >
            To find notes by meaning with {splitModelRef(clearing.model).model} again, all of them have to be
            sent and paid again.
          </Confirm>
        )}

        <Failed error={error} />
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

        {current &&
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
                <button type="button" className="conn-link is-danger" onClick={() => void stop()}>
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
                  disabled={saving}
                  onClick={() => void reindex(isReady)}
                >
                  {indexAction}
                </button>
                {activeCached && (
                  <button type="button" className="conn-link is-danger" onClick={() => void drop(current)}>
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
                <button type="button" className="conn-link is-danger" onClick={() => void drop(cm.model)}>
                  Clear
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
