import { useState } from 'react'
import type { AvailableModel, ModelPrice, ModelSettings } from '../api'
import { setLevels, setPrice, toggleChat, toggleImage, toggleVoice } from './models'

function ThinkingLevels({
  model,
  enabled,
  change,
}: {
  model: AvailableModel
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

const prices = [
  { key: 'read', label: 'Read', name: 'reads' },
  { key: 'cached', label: 'From cache', name: 'reads from the cache' },
  { key: 'written', label: 'Written', name: 'writes' },
] as const

/** What a model costs. The known price shows in the empty fields, and the owner's own one replaces it. */
function Price({
  model: { id, price: known },
  own,
  change,
}: {
  model: AvailableModel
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
    <div className="model-levels model-price" role="group" aria-label={`Price of ${id}`}>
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
      {mine && !complete(mine) && <span role="status">Needs Read and Written</span>}
    </div>
  )
}

/** One of the provider's models, with what it is enabled for. */
export function ModelRow({
  model,
  choices,
  change,
}: {
  model: AvailableModel
  choices: ModelSettings
  change: (choices: ModelSettings) => void
}) {
  const { id } = model
  const chat = Object.hasOwn(choices.models, id)
  return (
    <div className="model-row">
      <div className="model-actions">
        <span>{id}</span>
        <label>
          <input
            type="checkbox"
            aria-label={`Chat: ${id}`}
            checked={chat}
            disabled={!model.chat}
            onChange={() => change(toggleChat(choices, id))}
          />
          Chat
        </label>
        <label>
          <input
            type="checkbox"
            aria-label={`Image: ${id}`}
            checked={choices.imageModels.includes(id)}
            disabled={!model.image}
            onChange={() => change(toggleImage(choices, id))}
          />
          Image
        </label>
        <label>
          <input
            type="checkbox"
            aria-label={`Voice: ${id}`}
            checked={choices.voiceModel === id}
            disabled={!model.voice}
            onChange={() => change(toggleVoice(choices, id))}
          />
          Voice
        </label>
      </div>
      {chat && (
        <>
          <ThinkingLevels
            model={model}
            enabled={choices.models[id]}
            change={(levels) => change(setLevels(choices, id, levels))}
          />
          <Price
            model={model}
            own={choices.prices?.[id]}
            change={(price) => change(setPrice(choices, id, price))}
          />
        </>
      )}
    </div>
  )
}
