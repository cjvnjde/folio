import { Check, Image, MessageSquare, Mic } from 'lucide-react'
import type { ModelSettings } from '../api'

const icons = { Chat: MessageSquare, Image, Voice: Mic }

/** The enabled models and their defaults. */
export function SelectedModels({ config }: { config: ModelSettings }) {
  const chat = Object.entries(config.models)
  const images = config.imageModels
  const { voiceModel } = config
  if (!chat.length && !images.length && !voiceModel) return <p className="muted">No models enabled</p>
  return (
    <ul className="selected-models" aria-label="Enabled models">
      {[
        ...chat.map(([id, levels]) => ({ id, levels, kind: 'Chat' as const })),
        ...images.map((id) => ({ id, levels: [], kind: 'Image' as const })),
        ...(voiceModel ? [{ id: voiceModel, levels: [], kind: 'Voice' as const }] : []),
      ].map(({ id, kind, levels }) => {
        const primary = id === { Chat: config.model, Image: config.imageModel, Voice: voiceModel }[kind]
        const Icon = icons[kind]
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
