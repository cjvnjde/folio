import { Modal } from './Dialogs'
import { ModelSettings } from './ModelSettings'
import type { AIPreferences, Session } from './types'

export interface SettingsValues {
  theme?: Session['theme']
  contentWidth: 'narrow' | 'medium' | 'wide'
  revealMarkup: boolean
  ai: AIPreferences
}

export function Settings({
  session,
  values,
  onModels,
  update,
  close,
}: {
  session: Session
  values: SettingsValues
  onModels: (config: Session['ai']) => void
  update: (change: Partial<SettingsValues>) => void
  close: () => void
}) {
  const { ai } = values
  const config = session.ai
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
          <label>
            Reveal Markdown on focus
            <input
              type="checkbox"
              role="switch"
              checked={values.revealMarkup}
              onChange={(e) => update({ revealMarkup: e.target.checked })}
            />
          </label>
          <small>Double-click a preview to edit its source, or switch to Source for the whole note.</small>
        </section>
        <section>
          <h3>AI</h3>
          <label>
            Enable AI features
            <input
              type="checkbox"
              role="switch"
              checked={ai.enabled}
              onChange={(e) => update({ ai: { enabled: e.target.checked } })}
            />
          </label>
          {!ai.enabled ? (
            <small>Comments stay in your vault. Nothing is sent to AI.</small>
          ) : config.configured ? (
            <ModelSettings config={config} onSave={onModels} />
          ) : (
            <small>No AI provider is configured on the server.</small>
          )}
        </section>
      </div>
    </Modal>
  )
}
