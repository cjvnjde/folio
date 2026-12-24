import { useState, type ReactNode } from 'react'
import type { AvailableModel, ModelSettings } from '../api'
import { Select } from '../ui/Select'
import { ModelRow } from './ModelRow'
import { missingDefault } from './models'

const page = 50

/** Where the owner chooses from the provider's models. */
export function ModelsForm({
  catalog,
  choices,
  change,
  busy,
  refresh,
  messages,
  cancel,
  save,
}: {
  catalog: AvailableModel[]
  choices: ModelSettings
  change: (choices: ModelSettings) => void
  busy?: 'saving' | 'refreshing'
  /** The button that loads the provider's models again. */
  refresh: ReactNode
  messages: { notice: string; error: string }
  cancel: () => void
  save: () => void
}) {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(page)
  const chat = Object.keys(choices.models)
  const images = choices.imageModels
  const levels = choices.models[choices.model] ?? []
  const filter = query.trim().toLowerCase()
  const visible = filter ? catalog.filter((m) => m.id.toLowerCase().includes(filter)) : catalog
  const incomplete = missingDefault(choices)
  return (
    <fieldset className="model-settings" disabled={!!busy} aria-label="Workspace models">
      <div className="model-actions">
        <input
          type="search"
          aria-label="Search models"
          placeholder={`Search ${catalog.length} provider models…`}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setLimit(page)
          }}
        />
        {refresh}
      </div>
      <div className="model-list" key={filter}>
        {!visible.length && <div className="muted">No matching models</div>}
        {visible.slice(0, limit).map((model) => (
          <ModelRow key={model.id} model={model} choices={choices} change={change} />
        ))}
        {visible.length > limit && <button onClick={() => setLimit(limit + page)}>Show more models</button>}
      </div>
      {chat.length > 0 && (
        <>
          <label>
            Chat model
            <Select
              value={choices.model}
              options={chat}
              placeholder="Choose default"
              onChange={(model) => change({ ...choices, model, defaultEffort: '' })}
            />
          </label>
          <label>
            Thinking level
            <Select
              disabled={!levels.length}
              value={choices.defaultEffort ?? ''}
              options={[{ value: '', label: 'Provider default' }, ...levels]}
              onChange={(defaultEffort) => change({ ...choices, defaultEffort })}
            />
          </label>
        </>
      )}
      {images.length > 0 && (
        <label>
          Image model
          <Select
            value={choices.imageModel}
            options={images}
            placeholder="Choose default"
            onChange={(imageModel) => change({ ...choices, imageModel })}
          />
        </label>
      )}
      {messages.notice && <small role="status">{messages.notice}</small>}
      {incomplete && <small>Choose a default for each enabled feature before saving.</small>}
      {messages.error && <small role="alert">{messages.error}</small>}
      <div className="model-actions">
        <span className="muted">
          {chat.length} chat · {images.length} image · {choices.voiceModel ? 1 : 0} voice
        </span>
        <button onClick={cancel}>Cancel</button>
        <button className="primary" disabled={incomplete} onClick={save}>
          {busy === 'saving' ? 'Saving…' : busy ? 'Refreshing…' : 'Save models'}
        </button>
      </div>
    </fieldset>
  )
}
