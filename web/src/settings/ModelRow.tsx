import { useState } from 'react'
import type { AvailableModel, ModelSettings } from '../api'
import { setLevels, toggleChat, toggleImage, toggleVoice } from './models'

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
        <ThinkingLevels
          model={model}
          enabled={choices.models[id]}
          change={(levels) => change(setLevels(choices, id, levels))}
        />
      )}
    </div>
  )
}
