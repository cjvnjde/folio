import { useState, type ReactNode } from 'react'
import type { AvailableModel, ModelSettings } from '../api'
import { Select } from '../ui/Select'
import { ModelRow } from './ModelRow'
import { assign, chosen, missingDefault, roles, type Role } from './models'

const page = 50

const texts: Record<Role, { name: string; use?: string; none: string }> = {
  default: { name: 'Chat model', none: 'Choose default' },
  advanced: { name: 'Advanced model', use: 'Advises on hard work', none: 'None' },
  cheap: { name: 'Cheap model', use: 'Searches and reads', none: 'Same as chat model' },
}

/** Which model has a role, and how much it thinks. */
function RoleFields({
  role,
  choices,
  change,
}: {
  role: Role
  choices: ModelSettings
  change: (choices: ModelSettings) => void
}) {
  const { name, use, none } = texts[role]
  const { model, effort } = chosen(choices, role)
  const levels = choices.models[model] ?? []
  const ids = Object.keys(choices.models)
  return (
    <div className="model-role">
      <span>
        {name}
        {use && <small>{use}</small>}
      </span>
      <div>
        <Select
          aria-label={name}
          title={model || none}
          value={model}
          options={role === 'default' ? ids : [{ value: '', label: none }, ...ids]}
          placeholder={none}
          onChange={(model) => change(assign(choices, role, { model, effort: '' }))}
        />
        {levels.length > 0 && (
          <Select
            aria-label={`Thinking level of the ${name.toLowerCase()}`}
            value={effort}
            options={[{ value: '', label: 'Default' }, ...levels]}
            onChange={(effort) => change(assign(choices, role, { model, effort }))}
          />
        )}
      </div>
    </div>
  )
}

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
      {chat.length > 0 &&
        roles.map((role) => <RoleFields key={role} role={role} choices={choices} change={change} />)}
      {images.length > 0 && (
        <div className="model-role">
          <span>Image model</span>
          <div>
            <Select
              aria-label="Image model"
              title={choices.imageModel}
              value={choices.imageModel}
              options={images}
              placeholder="Choose default"
              onChange={(imageModel) => change({ ...choices, imageModel })}
            />
          </div>
        </div>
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
