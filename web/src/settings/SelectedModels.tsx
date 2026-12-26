import { Check, Image, MessageSquare, Mic } from 'lucide-react'
import type { ModelSettings } from '../api'
import { chosen, roles } from './models'

const names = { default: 'Default', advanced: 'Advanced', cheap: 'Cheap' }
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
        const has = kind === 'Chat' ? roles.filter((role) => chosen(config, role).model === id) : []
        const badges =
          kind === 'Chat'
            ? has.map((role) => names[role])
            : id === { Image: config.imageModel, Voice: voiceModel }[kind]
              ? [names.default]
              : []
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
                  const used = has.some((role) => chosen(config, role).effort === level)
                  return (
                    <span
                      className="model-level"
                      key={level}
                      title={used ? 'Default thinking level' : undefined}
                    >
                      {used && <Check size={11} aria-label="Default" />} {level}
                    </span>
                  )
                })}
              </div>
            </div>
            {badges.length > 0 && (
              <div className="model-badges">
                {badges.map((name) => (
                  <span className="model-default" key={name}>
                    {name}
                  </span>
                ))}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
