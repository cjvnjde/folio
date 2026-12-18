import { Modal } from './Dialogs'
import type { AIPreferences, Session } from './types'

export interface SettingsValues {
  theme?: Session['theme']
  contentWidth: 'narrow' | 'medium' | 'wide'
  ai: AIPreferences
}

export function Settings({
  session,
  values,
  update,
  close,
}: {
  session: Session
  values: SettingsValues
  update: (change: Partial<SettingsValues>) => void
  close: () => void
}) {
  const { ai } = values
  const config = session.ai
  const model = ai.model || config.model
  const levels = config.models[model] ?? []
  const setAI = (change: Partial<AIPreferences>) => update({ ai: { ...ai, ...change } })
  return (
    <Modal title="Settings" close={close}>
      <div className="settings">
        <section>
          <h3>Appearance</h3>
          <label>
            Theme
            <select
              value={values.theme ?? session.theme}
              onChange={(e) => update({ theme: e.target.value as Session['theme'] })}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label>
            Content width
            <select
              value={values.contentWidth}
              onChange={(e) => update({ contentWidth: e.target.value as SettingsValues['contentWidth'] })}
            >
              <option value="narrow">Narrow</option>
              <option value="medium">Medium</option>
              <option value="wide">Wide</option>
            </select>
          </label>
        </section>
        <section>
          <h3>AI</h3>
          <label>
            Enable AI features
            <input
              type="checkbox"
              role="switch"
              checked={ai.enabled}
              onChange={(e) => setAI({ enabled: e.target.checked })}
            />
          </label>
          {ai.enabled && config.configured && (
            <>
              <label>
                Chat model
                <select value={ai.model} onChange={(e) => setAI({ model: e.target.value, effort: '' })}>
                  <option value="">{config.model} (default)</option>
                  {Object.keys(config.models)
                    .filter((name) => name !== config.model)
                    .map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                </select>
              </label>
              <label>
                Thinking level
                <select
                  disabled={!levels.length}
                  value={ai.effort}
                  onChange={(e) => setAI({ effort: e.target.value })}
                >
                  <option value="">
                    {model === config.model && config.defaultEffort
                      ? `${config.defaultEffort} (default)`
                      : 'Default'}
                  </option>
                  {levels.map((level) => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
              </label>
              {config.imageModel && (
                <label>
                  Image model
                  <select value={ai.imageModel} onChange={(e) => setAI({ imageModel: e.target.value })}>
                    <option value="">{config.imageModel} (default)</option>
                    {config.imageModels
                      ?.filter((name) => name !== config.imageModel)
                      .map((name) => (
                        <option key={name}>{name}</option>
                      ))}
                  </select>
                </label>
              )}
            </>
          )}
          <small>
            {!ai.enabled
              ? 'Comments stay local to your vault. Nothing is sent to AI.'
              : !config.configured
                ? 'No AI provider is configured on the server.'
                : 'These defaults apply on this device. Chat commands can override them per note.'}
          </small>
        </section>
      </div>
    </Modal>
  )
}
