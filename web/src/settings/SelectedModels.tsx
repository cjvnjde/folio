import { Check, Image, MessageSquare } from 'lucide-react'
import type { ModelSettings } from '../api'

/** The enabled models and their defaults. */
export function SelectedModels({ config }: { config: ModelSettings }) {
  const chat = Object.entries(config.models)
  const images = config.imageModels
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
