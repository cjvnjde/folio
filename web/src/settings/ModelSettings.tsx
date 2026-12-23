import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  getModels,
  saveModels,
  type AIConfig,
  type AvailableModel,
  type ModelSettings as Choices,
} from '../api'
import { errorMessage } from '../lib/errors'
import type { Session } from '../session/session'
import { getPrivate, putPrivate } from '../sync/storage'
import { lists, reconcile } from './models'
import { ModelsForm } from './ModelsForm'
import { SelectedModels } from './SelectedModels'
import './model-settings.css'

/** The provider's models as they were last loaded, kept on a trusted device. */
interface Catalog {
  models: AvailableModel[]
  fetched: number
}

/** Shows which AI models are enabled, and lets the owner change that. */
export function ModelSettings({ session, onSave }: { session: Session; onSave: (config: AIConfig) => void }) {
  const config = session.ai
  const cacheKey = 'provider-models:' + config.endpoint
  const [cache, setCache] = useState<Catalog>()
  const [editing, setEditing] = useState<{ choices: Choices; catalog: AvailableModel[]; opened: number }>()
  const [busy, setBusy] = useState<'saving' | 'refreshing'>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!session.trusted) return
    let live = true
    void getPrivate<Catalog>(session, cacheKey)
      .then((stored) => {
        if (live && stored?.models.length) setCache((prev) => prev ?? stored)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [session, cacheKey])

  function manage(models: AvailableModel[], saved: Choices) {
    const { choices, catalog, stale } = reconcile(models, saved)
    setError('')
    setNotice(stale ? 'Some saved choices are no longer available. Saving will remove them.' : '')
    setEditing({ choices, catalog, opened: Date.now() })
  }
  async function run(kind: 'saving' | 'refreshing', task: () => Promise<void>) {
    setBusy(kind)
    setError('')
    try {
      await task()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }
  const refresh = (open: boolean) =>
    run('refreshing', async () => {
      const { models, config: saved } = await getModels()
      const next = { models, fetched: Date.now() }
      setCache(next)
      if (session.trusted) void putPrivate(session, cacheKey, next).catch(() => {})
      onSave(saved)
      if (open) manage(models, editing?.choices ?? saved)
      else setNotice('Model list refreshed.')
    })
  const save = (choices: Choices) =>
    run('saving', async () => {
      onSave(await saveModels(choices))
      setEditing(undefined)
      setNotice('Models saved for this workspace.')
    })

  if (!config.configured) return null
  const refreshButton = (
    <button
      type="button"
      className="icon"
      disabled={!!busy}
      aria-label="Refresh models"
      title="Refresh models"
      onClick={() => void refresh(!!editing)}
    >
      <RefreshCw size={15} />
    </button>
  )
  if (editing) {
    const { choices, catalog, opened } = editing
    return (
      <ModelsForm
        // A new list starts at the top, without a search.
        key={opened}
        {...{ choices, catalog, busy }}
        refresh={refreshButton}
        messages={{ notice, error }}
        change={(choices) => setEditing({ ...editing, choices })}
        cancel={() => {
          setEditing(undefined)
          setError('')
          setNotice('')
        }}
        save={() => void save(choices)}
      />
    )
  }
  return (
    <div className="model-settings">
      <div className="model-actions">
        <h3>Models</h3>
        {refreshButton}
        <button
          className="secondary"
          disabled={!!busy}
          onClick={() =>
            cache && lists(cache.models, config) ? manage(cache.models, config) : void refresh(true)
          }
        >
          {busy ? 'Refreshing…' : 'Manage models'}
        </button>
      </div>
      <SelectedModels config={config} />
      <div className="muted model-provider">
        {config.endpoint}
        {cache && (
          <span title={new Date(cache.fetched).toLocaleString()}>
            {' '}
            · {cache.models.length} models in catalog
          </span>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
      {notice && <small role="status">{notice}</small>}
    </div>
  )
}
