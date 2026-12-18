import { useEffect, useState } from 'react'
import { Check, Image, MessageSquare, RefreshCw } from 'lucide-react'
import { getPrivate, putPrivate } from './sync/storage'
import { api } from './api'
import type { Session } from './types'
import './model-settings.css'

type AI = Session['ai']
interface ProviderModel {
  id: string
  chat: boolean
  image: boolean
  levels?: string[]
}
interface Choices {
  model: string
  models: AI['models']
  defaultEffort: string
  imageModel: string
  imageModels: string[]
}

function ThinkingLevels({
  model,
  enabled,
  change,
}: {
  model: ProviderModel
  enabled: string[]
  change: (levels: string[]) => void
}) {
  const [custom, setCustom] = useState('')
  const name = custom.trim()
  const levels = model.levels ?? [...new Set(['minimal', 'low', 'medium', 'high', 'xhigh', ...enabled])]
  if (!levels.length) return <span className="muted">No thinking levels</span>
  return (
    <div className="model-levels" role="group" aria-label={`Thinking levels for ${model.id}`}>
      <span className="muted">
        {model.levels ? 'Thinking' : 'Thinking · select supported levels manually'}
      </span>
      {levels.map((level) => (
        <button
          type="button"
          key={level}
          aria-pressed={enabled.includes(level)}
          onClick={() =>
            change(enabled.includes(level) ? enabled.filter((l) => l !== level) : [...enabled, level])
          }
        >
          {level}
        </button>
      ))}
      {!model.levels && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!name || levels.includes(name)) return
            change([...enabled, name])
            setCustom('')
          }}
        >
          <input
            aria-label={`Custom thinking level for ${model.id}`}
            placeholder="Custom level"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
          <button disabled={!name || levels.includes(name)}>Add</button>
        </form>
      )}
    </div>
  )
}

interface Catalog {
  models: ProviderModel[]
  fetched: number
}

function SelectedModels({ config }: { config: AI }) {
  const chat = Object.entries(config.models)
  const images = config.imageModels ?? []
  if (!chat.length && !images.length) return <p className="muted">No models enabled</p>
  return (
    <ul className="selected-models" aria-label="Enabled models">
      {[
        ...chat.map(([id, levels]) => ({ id, levels, kind: 'Chat' })),
        ...images.map((id) => ({ id, levels: [], kind: 'Image' })),
      ].map(({ id, kind, levels }) => {
        const primary = id === (kind === 'Chat' ? config.model : config.imageModel)
        const Icon = kind === 'Chat' ? MessageSquare : Image
        return (
          <li key={kind + id}>
            <Icon size={15} aria-hidden="true" />
            <div>
              <strong>{id}</strong>
              <div className="model-summary">
                <span>{kind}</span>
                {levels.length > 0 && <span>· Thinking</span>}
                {levels.map((level) => {
                  const chosen = primary && level === config.defaultEffort
                  return (
                    <span
                      className="model-level"
                      key={level}
                      title={chosen ? 'Default thinking level' : undefined}
                    >
                      {chosen && <Check size={11} aria-label="Default" />} {level}
                    </span>
                  )
                })}
              </div>
            </div>
            {primary && <span className="model-default">Default</span>}
          </li>
        )
      })}
    </ul>
  )
}

export function ModelSettings({ session, onSave }: { session: Session; onSave: (config: AI) => void }) {
  const config = session.ai
  const cacheKey = 'provider-models:' + config.endpoint
  const [cache, setCache] = useState<Catalog>()
  const [catalog, setCatalog] = useState<ProviderModel[]>([])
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
  }, [session.trusted, session.vaultId, session.ownerId, cacheKey])
  const [draft, setDraft] = useState<Choices>()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(50)
  const [busy, setBusy] = useState<'saving' | 'refreshing'>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  function manage(models: ProviderModel[], saved: AI | Choices) {
    setError('')
    setNotice('')
    const chat = new Map<string, string[]>()
    const images = new Set(saved.imageModels)
    const byID = new Map(models.map((m) => [m.id, m]))
    let stale = false
    for (const [id, levels] of Object.entries(saved.models)) {
      const m = byID.get(id)
      if (!m?.chat) {
        stale = true
        continue
      }
      const supported = m.levels
      const available = supported ? levels.filter((l) => supported.includes(l)) : levels
      if (available.length !== levels.length) stale = true
      chat.set(id, available)
    }
    for (const id of images) {
      if (!byID.get(id)?.image) {
        stale = true
        images.delete(id)
      }
    }
    if (stale) setNotice('Some saved choices are no longer available. Saving will remove them.')
    setCatalog(
      [...models].sort((a, b) => {
        const aEnabled = chat.has(a.id) || images.has(a.id)
        const bEnabled = chat.has(b.id) || images.has(b.id)
        return Number(bEnabled) - Number(aEnabled) || a.id.localeCompare(b.id)
      }),
    )
    setDraft({
      models: Object.fromEntries(chat),
      model: chat.has(saved.model) ? saved.model : '',
      defaultEffort:
        saved.defaultEffort && chat.get(saved.model)?.includes(saved.defaultEffort)
          ? saved.defaultEffort
          : '',
      imageModels: [...images],
      imageModel: saved.imageModel && images.has(saved.imageModel) ? saved.imageModel : '',
    })
    setQuery('')
    setLimit(50)
  }

  async function refresh(open = false) {
    setBusy('refreshing')
    setError('')
    try {
      const { models, config: saved } = await api<{ models: ProviderModel[]; config: AI }>('/api/ai/models')
      const next = { models, fetched: Date.now() }
      setCache(next)
      if (session.trusted) void putPrivate(session, cacheKey, next).catch(() => {})
      onSave(saved)
      if (open || draft) manage(models, draft ?? saved)
      else setNotice('Model list refreshed.')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(undefined)
    }
  }

  async function save() {
    setBusy('saving')
    setError('')
    try {
      const saved = await api<AI>('/api/ai/models', { method: 'PUT', body: JSON.stringify(draft) })
      onSave(saved)
      setDraft(undefined)
      setCatalog([])
      setNotice('Models saved for this workspace.')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(undefined)
    }
  }

  if (!config.configured) return null
  const refreshButton = (
    <button
      type="button"
      className="icon"
      disabled={!!busy}
      aria-label="Refresh models"
      title="Refresh models"
      onClick={() => void refresh()}
    >
      <RefreshCw size={15} />
    </button>
  )
  if (!draft) {
    return (
      <div className="model-settings">
        <div className="model-actions">
          <h3>Models</h3>
          {refreshButton}
          <button
            className="secondary"
            disabled={!!busy}
            onClick={() => (cache ? manage(cache.models, config) : void refresh(true))}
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

  const ids = Object.keys(draft.models)
  const levels = draft.models[draft.model] ?? []
  const filter = query.trim().toLowerCase()
  const visible = filter ? catalog.filter((m) => m.id.toLowerCase().includes(filter)) : catalog
  const missingDefault =
    (ids.length > 0 && !draft.model) || (draft.imageModels.length > 0 && !draft.imageModel)
  return (
    <fieldset className="model-settings" disabled={!!busy} aria-label="Workspace models">
      <div className="model-actions">
        <input
          type="search"
          aria-label="Search models"
          placeholder={`Search ${catalog.length} provider models`}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setLimit(50)
          }}
        />
        {refreshButton}
      </div>
      <div className="model-list" key={filter}>
        {!visible.length && <div className="muted">No matching models</div>}
        {visible.slice(0, limit).map((m) => {
          const { id } = m
          const chat = Object.hasOwn(draft.models, id)
          const image = draft.imageModels.includes(id)
          return (
            <div className="model-row" key={id}>
              <div className="model-actions">
                <span>{id}</span>
                <label>
                  <input
                    type="checkbox"
                    aria-label={`Chat: ${id}`}
                    checked={chat}
                    disabled={!m.chat}
                    onChange={() => {
                      const models: AI['models'] = { ...draft.models, [id]: [] }
                      if (chat) delete models[id]
                      const model = chat ? (draft.model === id ? '' : draft.model) : draft.model || id
                      setDraft({
                        ...draft,
                        models,
                        model,
                        defaultEffort: model === draft.model ? draft.defaultEffort : '',
                      })
                    }}
                  />
                  Chat
                </label>
                <label>
                  <input
                    type="checkbox"
                    aria-label={`Image: ${id}`}
                    checked={image}
                    disabled={!m.image}
                    onChange={() => {
                      const imageModels = image
                        ? draft.imageModels.filter((i) => i !== id)
                        : [...draft.imageModels, id]
                      const imageModel = image
                        ? draft.imageModel === id
                          ? ''
                          : draft.imageModel
                        : draft.imageModel || id
                      setDraft({ ...draft, imageModels, imageModel })
                    }}
                  />
                  Image
                </label>
              </div>
              {chat && (
                <ThinkingLevels
                  model={m}
                  enabled={draft.models[id]}
                  change={(selected) =>
                    setDraft({
                      ...draft,
                      models: { ...draft.models, [id]: selected },
                      defaultEffort:
                        draft.model === id && !selected.includes(draft.defaultEffort)
                          ? ''
                          : draft.defaultEffort,
                    })
                  }
                />
              )}
            </div>
          )
        })}
        {visible.length > limit && <button onClick={() => setLimit(limit + 50)}>Show more models</button>}
      </div>
      {ids.length > 0 && (
        <>
          <label>
            Chat model
            <select
              value={draft.model}
              onChange={(e) => setDraft({ ...draft, model: e.target.value, defaultEffort: '' })}
            >
              {!draft.model && <option value="">Choose default</option>}
              {ids.map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </label>
          <label>
            Thinking level
            <select
              disabled={!levels.length}
              value={draft.defaultEffort}
              onChange={(e) => setDraft({ ...draft, defaultEffort: e.target.value })}
            >
              <option value="">Provider default</option>
              {levels.map((level) => (
                <option key={level}>{level}</option>
              ))}
            </select>
          </label>
        </>
      )}
      {draft.imageModels.length > 0 && (
        <label>
          Image model
          <select
            value={draft.imageModel}
            onChange={(e) => setDraft({ ...draft, imageModel: e.target.value })}
          >
            {!draft.imageModel && <option value="">Choose default</option>}
            {draft.imageModels.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
      )}
      {notice && <small role="status">{notice}</small>}
      {missingDefault && <small>Choose a default for each enabled feature before saving.</small>}
      {error && <small role="alert">{error}</small>}
      <div className="model-actions">
        <span className="muted">
          {ids.length} chat · {draft.imageModels.length} image
        </span>
        <button
          onClick={() => {
            setDraft(undefined)
            setCatalog([])
            setError('')
            setNotice('')
          }}
        >
          Cancel
        </button>
        <button className="primary" disabled={missingDefault} onClick={save}>
          {busy === 'saving' ? 'Saving…' : busy ? 'Refreshing…' : 'Save models'}
        </button>
      </div>
    </fieldset>
  )
}
