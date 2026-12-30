import { useState } from 'react'
import type { AvailableModel, ModelPrice, ModelSettings, ProviderInfo } from '../api'
import { formatModelLabel, providerNameOf, shortModelName, splitModelRef } from '../lib/modelName'
import { Select } from '../ui/Select'
import { effortOf, levelsOf, setEffort, setLevels, setPrice, type Role } from './models'

interface Props {
  id: string
  /** What the provider says about it, once that is here. */
  model?: AvailableModel
  choices: ModelSettings
  change: (choices: ModelSettings) => void
}

/** The thinking level that a chat model works with, in its row. */
export function ThinkingLevel({ id, model, choices, change }: Props) {
  const levels = levelsOf(model, choices.models[id])
  if (!levels.length) return null
  return (
    <Select
      className="model-level"
      aria-label={`Thinking level of ${id}`}
      title="How much it thinks"
      value={effortOf(choices, id)}
      options={[{ value: '', label: 'Default' }, ...levels]}
      onChange={(effort) => change(setEffort(choices, id, effort))}
    />
  )
}

/** What can be set for a chat model besides its row. */
export function ChatModelDetails({ id, model, choices, change }: Props) {
  return (
    <>
      <OfferedLevels
        id={id}
        known={!!model?.levels}
        levels={levelsOf(model, choices.models[id])}
        enabled={choices.models[id]}
        change={(levels) => change(setLevels(choices, id, levels))}
      />
      <Price
        id={id}
        known={model?.price}
        own={choices.prices?.[id]}
        change={(price) => change(setPrice(choices, id, price))}
      />
    </>
  )
}

/** Which thinking levels a message can choose. */
function OfferedLevels({
  id,
  known,
  levels,
  enabled,
  change,
}: {
  id: string
  /** Whether the provider says which ones there are. */
  known: boolean
  levels: string[]
  enabled: string[]
  change: (levels: string[]) => void
}) {
  const [custom, setCustom] = useState('')
  const name = custom.trim()
  if (!levels.length) return <span className="muted">No thinking levels</span>
  return (
    <div className="model-fields" role="group" aria-label={`Thinking levels of ${id} in the chat`}>
      <span className="muted">Levels to choose from in the chat</span>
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
      {!known && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!name || levels.includes(name)) return
            change([...enabled, name])
            setCustom('')
          }}
        >
          <input
            aria-label={`Another thinking level of ${id}`}
            placeholder="Another level"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
          {name && <button disabled={levels.includes(name)}>Add</button>}
        </form>
      )}
    </div>
  )
}

const prices = [
  { key: 'read', label: 'Reads', name: 'reads' },
  { key: 'cached', label: 'From cache', name: 'reads from the cache' },
  { key: 'written', label: 'Writes', name: 'writes' },
] as const

/** What a model costs. The known price shows in the empty fields, and the owner's own one replaces it. */
function Price({
  id,
  known,
  own,
  change,
}: {
  id: string
  known?: ModelPrice
  own?: ModelPrice
  change: (price?: ModelPrice) => void
}) {
  const [typed, setTyped] = useState(() => ({
    read: own?.read.toString() ?? '',
    cached: own?.cached?.toString() ?? '',
    written: own?.written.toString() ?? '',
  }))
  // An empty field keeps the price that is known.
  const priceOf = (fields: typeof typed): Partial<ModelPrice> | undefined => {
    const value = (key: keyof typeof typed) => (fields[key].trim() ? Number(fields[key]) : known?.[key])
    if (!Object.values(fields).some((field) => field.trim())) return
    return { read: value('read'), cached: value('cached'), written: value('written') }
  }
  const complete = (price?: Partial<ModelPrice>): price is ModelPrice =>
    price?.read !== undefined && price.written !== undefined
  function type(key: keyof typeof typed, text: string) {
    const next = { ...typed, [key]: text }
    setTyped(next)
    const price = priceOf(next)
    change(complete(price) ? price : undefined)
  }
  const mine = priceOf(typed)
  return (
    <div className="model-fields model-price" role="group" aria-label={`Price of ${id}`}>
      <span className="muted">$ per million tokens</span>
      {prices.map(({ key, label, name }) => (
        <label key={key}>
          {label}
          <input
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            aria-label={`Price for what ${id} ${name}`}
            placeholder={known?.[key] === undefined ? '–' : String(+known[key].toPrecision(3))}
            value={typed[key]}
            onChange={(event) => type(key, event.target.value)}
          />
        </label>
      ))}
      {mine && !complete(mine) && <span role="status">Needs Reads and Writes</span>}
    </div>
  )
}

const texts: Record<Role, { name: string; use: string; none: string }> = {
  advanced: { name: 'Advanced', use: 'Advises on hard work', none: 'None' },
  cheap: { name: 'Cheap', use: 'Searches and reads', none: 'Same as chat' },
}

/** Concise model-first label so role dropdowns stay readable even beside a thinking-level picker. */
function roleModelLabel(id: string, allIds: readonly string[], providers?: readonly ProviderInfo[]) {
  const short = shortModelName(id)
  const providerIds = new Set(allIds.map((other) => splitModelRef(other).providerId))
  const duplicateShort = allIds.filter((other) => shortModelName(other) === short).length > 1
  if (providerIds.size <= 1 && !duplicateShort) return short
  const { providerId, model } = splitModelRef(id)
  const provider = providerNameOf(providerId, providers)
  const name = duplicateShort && providerIds.size <= 1 ? model : short
  return provider ? `${name} · ${provider}` : name
}

/** Which chat model does this kind of work for the default one, and how much it thinks. */
export function RoleFields({
  role,
  choices,
  change,
  providers,
}: Omit<Props, 'id' | 'model'> & { role: Role; providers?: readonly ProviderInfo[] }) {
  const { name, use, none } = texts[role]
  const { model, effort } = choices[role] ?? { model: '', effort: '' }
  const levels = model ? choices.models[model] : []
  const ids = Object.keys(choices.models)
  return (
    <div className="model-role">
      <span>
        {name}
        <small>{use}</small>
      </span>
      <Select
        aria-label={`${name} model`}
        title={model ? formatModelLabel(model, providers) : none}
        value={model}
        options={[
          { value: '', label: none },
          ...ids.map((id) => ({ value: id, label: roleModelLabel(id, ids, providers) })),
        ]}
        // It starts with the thinking level that the model has in its row.
        onChange={(id) => change({ ...choices, [role]: { model: id, effort: effortOf(choices, id) } })}
      />
      {levels.length > 0 && (
        <Select
          className="model-level"
          aria-label={`Thinking level of the ${name.toLowerCase()} model`}
          title="How much it thinks"
          value={effort}
          options={[{ value: '', label: 'Default' }, ...levels]}
          onChange={(effort) => change({ ...choices, [role]: { model, effort } })}
        />
      )}
    </div>
  )
}
